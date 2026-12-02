import asyncio
from collections import deque
from dataclasses import dataclass, field
import logging
from datetime import datetime, timedelta
from typing import TYPE_CHECKING
from time import monotonic
from types import SimpleNamespace
from uuid import UUID, uuid4
from app.core.config import settings
from app.core.errors import BackendError
from app.db.models.frame import now
from app.services.events import events
from app.services.streaming.quality import prefer_h264

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from app.services.streaming.guided_search import Search


@dataclass
class ViewerState:
    peer: object
    track: object
    auth_token: str


@dataclass
class LiveState:
    source: str
    auth_token: str | None = None
    latest: bytes | None = None
    latest_at: datetime | None = None
    last_received: float = field(default_factory=monotonic)
    last_sampled: float = float("-inf")
    sequence: int = 0
    received_times: deque = field(default_factory=lambda: deque(maxlen=180))
    video_width: int | None = None
    video_height: int | None = None
    sampled: int = 0
    stored: int = 0
    rejected: int = 0
    dropped: int = 0
    error: str | None = None
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=1))
    updated: asyncio.Event = field(default_factory=asyncio.Event)
    worker: asyncio.Task | None = None
    detector_worker: asyncio.Task | None = None
    history_worker: asyncio.Task | None = None
    obstacle_worker: asyncio.Task | None = None
    obstacle_error: str | None = None
    watch_probe_at: float = 0.0
    guided_search: "Search | None" = None
    stop_sign_worker: asyncio.Task | None = None
    stop_sign_error: str | None = None
    stop_sign_alert_at: float = float("-inf")
    detection_queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=1))
    history_queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=32))
    last_detection_sampled: float = float("-inf")
    observation: dict | None = None
    observation_content: bytes | None = None
    detection_error: str | None = None
    detection_dropped: int = 0
    alert_history_dropped: int = 0
    alert_times: dict = field(default_factory=dict)
    peer: object | None = None
    readers: list = field(default_factory=list)
    connection_id: str = field(default_factory=lambda: str(uuid4()))
    relay: object | None = None
    video_track: object | None = None
    viewers: dict[str, ViewerState] = field(default_factory=dict)
    last_diagnostics: float = float("-inf")


class Streams:
    def __init__(self):
        self.states: dict[UUID, LiveState] = {}

    @staticmethod
    def record_frame(state, received):
        state.last_received = received
        state.sequence += 1
        state.received_times.append(received)
        while state.received_times and state.received_times[0] < received - 3:
            state.received_times.popleft()

    def start(self, session_id, source):
        if session_id in self.states:
            raise BackendError(
                "A producer is already connected to this session", 409, "stream_exists"
            )
        if len(self.states) >= settings.max_live_sessions:
            raise BackendError("Live session capacity reached", 429, "stream_capacity")
        state = LiveState(source=source)
        self.states[session_id] = state
        state.worker = asyncio.create_task(self.consume(session_id, state))
        state.detector_worker = asyncio.create_task(self.detect(session_id, state))
        state.history_worker = asyncio.create_task(self.persist_alerts(session_id, state))
        state.obstacle_worker = asyncio.create_task(self.detect_obstacles(session_id, state))
        state.stop_sign_worker = asyncio.create_task(self.detect_stop_signs(session_id, state))
        events.publish(session_id, {"type": "stream_started", "source": source})
        return state

    def push(self, session_id, content):
        state = self.states.get(session_id)
        if state is None:
            return
        if (
            not content.startswith(b"\xff\xd8")
            or len(content) > settings.max_upload_mb * 1024 * 1024
        ):
            raise BackendError(
                "Stream frames must be JPEG within upload limit", 422, "invalid_frame"
            )
        state.latest = content
        self.record_frame(state, monotonic())
        state.latest_at = now()
        state.updated.set()
        if monotonic() - state.last_detection_sampled < settings.detection_interval_seconds:
            return
        state.last_detection_sampled = monotonic()
        self.enqueue_detection(state, content, state.latest_at)

    def fresh_snapshot(self, session_id):
        state = self.states.get(session_id)
        if state and state.latest and state.latest_at and (
            now() - state.latest_at
        ).total_seconds() <= settings.detection_max_age_seconds:
            return state.latest, state.latest_at
        return None

    def fresh_detected_snapshot(self, session_id):
        state = self.states.get(session_id)
        if state and state.observation_content and state.observation and (
            now().isoformat() < state.observation["expires_at"]
        ):
            return state.observation_content, dict(state.observation)
        return None

    def enqueue_detection(self, state, content, timestamp):
        if state.detection_queue.full():
            state.detection_queue.get_nowait()
            state.detection_queue.task_done()
            state.detection_dropped += 1
        state.detection_queue.put_nowait((content, timestamp))

    def enqueue_sample(self, state, content, timestamp, objects=None):
        state.sampled += 1
        if state.queue.full():
            state.queue.get_nowait()
            state.queue.task_done()
            state.dropped += 1
        state.queue.put_nowait((content, timestamp, objects))

    async def detect(self, session_id, state):
        from app.services.frames.processing import detect_live
        from app.services.sessions import get_session
        from app.services.alerts import alert_candidates
        from app.services.ai import gemini

        while True:
            content, timestamp = await state.detection_queue.get()
            try:
                if (now() - timestamp).total_seconds() > settings.detection_max_age_seconds:
                    continue
                width, height, objects = await asyncio.to_thread(detect_live, content)
                session = await get_session(session_id, active=True)
                if self.states.get(session_id) is not state:
                    continue
                age = (now() - timestamp).total_seconds()
                if age > settings.detection_max_age_seconds:
                    continue
                state.detection_error = None
                observation = {
                    "type": "observation", "id": str(uuid4()),
                    "captured_at": timestamp.isoformat(),
                    "expires_at": (timestamp + timedelta(
                        seconds=settings.detection_max_age_seconds
                    )).isoformat(),
                    "width": width, "height": height,
                    "detected_objects": objects, "latency_ms": round(age * 1000, 1),
                }
                state.observation = observation
                state.observation_content = content
                if state.guided_search is not None:
                    from app.services.streaming.guided_search import observe

                    observation = observe(session_id, state, observation)
                events.publish(session_id, observation)
                if session.alerts_enabled and (not gemini.obstacles_configured() or state.obstacle_error):
                    view = SimpleNamespace(
                        width=width, height=height, detected_objects=objects, scene_flags=[],
                    )
                    candidates = alert_candidates(view, session.language)
                    current = monotonic()
                    # Cooldowns reset when a class disappears and never block
                    # another class of obstacle.
                    visible = {label for label, _ in candidates}
                    state.alert_times = {
                        key: value for key, value in state.alert_times.items()
                        if key == "gemini_obstacle" or (
                            key in visible and current - value < settings.alert_cooldown_seconds
                        )
                    }
                    for label, message in candidates:
                        if label in state.alert_times:
                            continue
                        state.alert_times[label] = current
                        alert = {
                            "type": "alert", "id": str(uuid4()), "frame_id": None,
                            "label": label, "message": message, "language": session.language,
                            "captured_at": observation["captured_at"],
                            "expires_at": observation["expires_at"],
                            "created_at": now().isoformat(), "latency_ms": observation["latency_ms"],
                        }
                        # Notification is independent of persistence and OCR.
                        events.publish(session_id, alert)
                        if state.history_queue.full():
                            state.history_queue.get_nowait()
                            state.history_queue.task_done()
                            state.alert_history_dropped += 1
                        state.history_queue.put_nowait(alert)
                if monotonic() - state.last_sampled >= settings.sample_interval_seconds:
                    state.last_sampled = monotonic()
                    self.enqueue_sample(state, content, timestamp, objects)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                state.detection_error = getattr(exc, "code", "detector_unavailable")
                events.publish(session_id, {"type": "detection_error", "code": state.detection_error})
                # Memory still works when the live detector is unavailable.
                if monotonic() - state.last_sampled >= settings.sample_interval_seconds:
                    state.last_sampled = monotonic()
                    self.enqueue_sample(state, content, timestamp)
            finally:
                state.detection_queue.task_done()

    async def detect_stop_signs(self, session_id, state):
        # OCR runs independently of obstacle detection, storage admission and
        # captioning. Await each bounded OCR call; never accumulate a backlog.
        while True:
            started = monotonic()
            try:
                await self.check_stop_sign(session_id, state)
                state.stop_sign_error = None
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                state.stop_sign_error = getattr(exc, "code", "stop_sign_ocr_unavailable")
                logger.warning("Stop-sign OCR failed for session %s: %s", session_id, state.stop_sign_error)
            await asyncio.sleep(max(0, settings.stop_sign_ocr_interval_seconds - (monotonic() - started)))

    async def check_stop_sign(self, session_id, state):
        from app.services.alerts import stop_sign_message
        from app.services.frames.processing import prepare_image, read_text
        from app.services.sessions import get_session

        if self.states.get(session_id) is not state:
            return
        snapshot = self.fresh_snapshot(session_id)
        if snapshot is None:
            return
        await get_session(session_id, active=True)
        content, timestamp = snapshot
        # Face redaction and image preparation must precede all OCR, including
        # frames rejected as duplicates by the separate memory pipeline.
        prepared = await asyncio.to_thread(prepare_image, content)
        text, confidence = await asyncio.to_thread(read_text, prepared)
        session = await get_session(session_id, active=True)
        expires_at = timestamp + timedelta(seconds=settings.stop_sign_ocr_max_age_seconds)
        if self.states.get(session_id) is not state or now() >= expires_at:
            return
        message = stop_sign_message(text, confidence, session.language)
        current = monotonic()
        if not message or current - state.stop_sign_alert_at < settings.alert_cooldown_seconds:
            return
        state.stop_sign_alert_at = current
        alert = {
            "type": "alert", "id": str(uuid4()), "frame_id": None,
            "label": "ocr_stop_sign", "message": message, "language": session.language,
            "captured_at": timestamp.isoformat(), "expires_at": expires_at.isoformat(),
            "created_at": now().isoformat(),
            "latency_ms": round((now() - timestamp).total_seconds() * 1000, 1),
        }
        events.publish(session_id, alert)
        if state.history_queue.full():
            state.history_queue.get_nowait()
            state.history_queue.task_done()
            state.alert_history_dropped += 1
        state.history_queue.put_nowait(alert)

    async def detect_obstacles(self, session_id, state):
        from app.services.streaming.guided_search import maintain
        from app.services.watch import checks

        # Separate from local detection/storage. No overlapping calls or backlog.
        await asyncio.sleep(settings.gemini_obstacle_interval_seconds)
        while True:
            started = monotonic()
            if state.guided_search is not None:
                maintain(session_id, state, self)
            try:
                async with asyncio.timeout(settings.gemini_walking_max_age_seconds):
                    await self.check_obstacles(session_id, state)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                state.obstacle_error = getattr(exc, "code", "gemini_obstacle_unavailable")
                logger.warning("Gemini obstacle check failed for session %s: %s", session_id, state.obstacle_error)
                events.publish(session_id, {"type": "obstacle_error", "code": state.obstacle_error})
            checks.offer(session_id, state, self)
            # Slow requests skip missed ticks, never trigger catch-up uploads.
            elapsed = monotonic() - started
            await asyncio.sleep(max(0, settings.gemini_obstacle_interval_seconds - elapsed))

    async def check_obstacles(self, session_id, state):
        from app.services.ai import gemini
        from app.services.ai.cloud_view import cloud_image
        from app.services.ai.safety import blocked_text
        from app.services import detection_memory
        from app.services.sessions import get_session
        from app.services.watch import enabled

        session = await get_session(session_id, active=True)
        if (not session.alerts_enabled and not enabled(session)) or self.states.get(session_id) is not state:
            return
        owner_id = getattr(session, "owner_id", None)
        watches = await detection_memory.pending(owner_id) if enabled(session) else []
        local = self.fresh_detected_snapshot(session_id) if watches else None
        if local:
            from datetime import datetime

            _, observation = local
            matched, watches = detection_memory.partition_local(watches, observation["detected_objects"])
            if matched and events.has_subscribers(session_id):
                notice = await detection_memory.fulfill(
                    owner_id, session_id, matched, datetime.fromisoformat(observation["captured_at"]),
                    datetime.fromisoformat(observation["expires_at"]), lambda: self.states.get(session_id) is state,
                )
                if notice:
                    events.publish(session_id, notice)
        if (not session.alerts_enabled and not watches) or not gemini.obstacles_configured():
            return
        snapshot = self.fresh_snapshot(session_id)
        if snapshot is None:
            return
        content, timestamp = snapshot
        # Reuse the face-redaction/resize path without waiting for persistence,
        # OCR, local detection or the enrichment/model queue.
        image = await asyncio.to_thread(cloud_image, content, False)
        if (now() - timestamp).total_seconds() > settings.detection_max_age_seconds:
            return
        # Recheck after image preparation: the switch may have changed while
        # face redaction ran on a worker thread.
        session = await get_session(session_id, active=True)
        if (not session.alerts_enabled and not (watches and enabled(session))
                or self.states.get(session_id) is not state):
            return
        if not enabled(session):
            watches = []
        if watches:
            result = await gemini.ask_obstacles(image, session.language, watches=watches)
        else:
            result = await gemini.ask_obstacles(image, session.language)
        session = await get_session(session_id, active=True)
        if (not session.alerts_enabled and not (watches and enabled(session))
                or self.states.get(session_id) is not state):
            return
        expires = timestamp + timedelta(seconds=settings.gemini_walking_max_age_seconds)
        if now() >= expires:
            raise BackendError("Automatic assessment expired", 503, "gemini_obstacle_stale")
        if session.alerts_enabled and blocked_text(result.answer):
            raise BackendError("Automatic assessment rejected", 503, "gemini_obstacle_invalid")
        if session.alerts_enabled and state.obstacle_error is not None:
            state.obstacle_error = None
            events.publish(session_id, {"type": "obstacle_status", "code": None})
        current = monotonic()
        obstacle_message = None
        if result.visible_path == "unobstructed" and not result.uncertain:
            state.alert_times.pop("gemini_obstacle", None)
        if (session.alerts_enabled and result.visible_path == "blocked" and not blocked_text(result.answer)
                and current - state.alert_times.get("gemini_obstacle", float("-inf")) >= settings.alert_cooldown_seconds):
            obstacle_message = result.answer
        # Only IDs included in this exact request may consume account memory.
        allowed = {watch["id"] for watch in watches}
        matched = [value for value in result.matched_alert_ids if value in allowed]
        # A camera publisher can be an older client with no alert listener.
        # Keep one-shot memory until there is somewhere to deliver the result.
        if matched and enabled(session) and events.has_subscribers(session_id):
            remembered_alert = await detection_memory.fulfill(
                owner_id, session_id, matched, timestamp, expires,
                lambda: self.states.get(session_id) is state, obstacle_message,
            )
            if remembered_alert:
                if obstacle_message:
                    state.alert_times["gemini_obstacle"] = current
                # All matches share one announcement, so simultaneous matches
                # and obstacle speech cannot interrupt one another.
                events.publish(session_id, remembered_alert)
                return
        if not obstacle_message:
            return
        state.alert_times["gemini_obstacle"] = current
        alert = {
            "type": "alert", "id": str(uuid4()), "frame_id": None,
            "label": "gemini_obstacle", "message": obstacle_message, "language": session.language,
            "captured_at": timestamp.isoformat(), "expires_at": expires.isoformat(),
            "created_at": now().isoformat(),
            "latency_ms": round((now() - timestamp).total_seconds() * 1000, 1),
        }
        events.publish(session_id, alert)
        if state.history_queue.full():
            state.history_queue.get_nowait()
            state.history_queue.task_done()
            state.alert_history_dropped += 1
        state.history_queue.put_nowait(alert)

    async def persist_alerts(self, session_id, state):
        from datetime import datetime
        from app.db.models import Alert
        from app.db.session import SessionFactory
        from app.services.sessions import get_session

        while True:
            alert = await state.history_queue.get()
            try:
                await get_session(session_id)
                async with SessionFactory() as db:
                    db.add(Alert(
                        id=UUID(alert["id"]), session_id=session_id, frame_id=None,
                        label=alert["label"], message=alert["message"],
                        captured_at=datetime.fromisoformat(alert["captured_at"]),
                    ))
                    await db.commit()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Live alert history could not be saved")
                events.publish(session_id, {"type": "alert_history_error"})
            finally:
                state.history_queue.task_done()

    async def consume(self, session_id, state):
        from app.services.frames.ingestion import ingest_bytes

        while True:
            content, timestamp, objects = await state.queue.get()
            try:
                result = await ingest_bytes(
                    content, session_id, captured_at=timestamp,
                    defer_enrichment=settings.live_defer_enrichment,
                    detected_objects=objects, emit_alerts=False,
                )
                if result.status == "stored":
                    state.stored += 1
                else:
                    state.rejected += 1
                state.error = None
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                state.error = exc.code if isinstance(exc, BackendError) else "processing_failed"
                logger.exception("Live frame processing failed")
                events.publish(session_id, {"type": "processing_error", "code": state.error})
            finally:
                state.queue.task_done()

    def status(self, session_id):
        state = self.states.get(session_id)
        if state is None:
            return {"streaming": False}
        times = state.received_times
        fps = ((len(times) - 1) / (times[-1] - times[0])
               if len(times) > 1 and times[-1] > times[0]
               and monotonic() - times[-1] < 1 else 0)
        return {
            "streaming": True,
            "source": state.source,
            "frames_received": state.sequence,
            "received_fps": round(fps, 1),
            "video_width": state.video_width,
            "video_height": state.video_height,
            "frames_sampled": state.sampled,
            "viewers": len(state.viewers),
            "sample_interval_seconds": settings.sample_interval_seconds,
            "frames_stored": state.stored,
            "frames_rejected": state.rejected,
            "frames_dropped": state.dropped,
            "last_frame_seconds_ago": monotonic() - state.last_received,
            "processing_error": state.error,
            "detection_error": state.detection_error,
            "obstacle_error": state.obstacle_error,
            "stop_sign_error": state.stop_sign_error,
            "stop_sign_ocr_interval_seconds": settings.stop_sign_ocr_interval_seconds,
            "gemini_obstacle_interval_seconds": settings.gemini_obstacle_interval_seconds,
            "detection_interval_seconds": settings.detection_interval_seconds,
            "detection_frames_dropped": state.detection_dropped,
            "alert_history_dropped": state.alert_history_dropped,
            "observation": state.observation if state.observation and (
                now().isoformat() < state.observation["expires_at"]
            ) else None,
        }

    async def log_performance(self, session_id):
        state = self.states.get(session_id)
        if state is None or monotonic() - state.last_diagnostics < 10:
            return
        state.last_diagnostics = monotonic()
        status = self.status(session_id)
        reports = {}
        for name, peer in [("publisher", state.peer), *[
            (f"viewer:{key}", viewer.peer) for key, viewer in state.viewers.items()
        ]]:
            if peer is None:
                continue
            stats = await peer.getStats()
            reports[name] = [{key: value for key, value in vars(item).items()
                              if key in {"type", "packetsReceived", "packetsLost", "jitter",
                                         "packetsSent", "bytesSent", "roundTripTime", "fractionLost"}}
                             for item in stats.values()
                             if item.type in {"inbound-rtp", "outbound-rtp", "remote-inbound-rtp"}]
        logging.getLogger("uvicorn.error").info(
            "Video performance session=%s input_fps=%s size=%sx%s forwarded=%s transport=%s",
            session_id, status.get("received_fps"), state.video_width, state.video_height,
            {key: getattr(viewer.track, "frames_forwarded", 0) for key, viewer in state.viewers.items()},
            reports,
        )

    async def stop(self, session_id, expected=None):
        if expected is not None and self.states.get(session_id) is not expected:
            return
        state = self.states.pop(session_id, None)
        if state is None:
            return
        from app.services.watch import checks

        if state.guided_search is not None:
            from app.services.streaming.guided_search import end

            end(session_id, state, "camera_ended")
        checks.disconnect(state.connection_id)
        state.updated.set()
        tasks = [
            task
            for task in [
                state.worker, state.detector_worker, state.history_worker,
                state.obstacle_worker, state.stop_sign_worker, *state.readers,
            ]
            if task and task is not asyncio.current_task()
        ]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if state.relay:
            await state.relay.close()
        for viewer_id in list(state.viewers):
            await close_viewer(state, viewer_id)
        if state.peer:
            await state.peer.close()
        events.publish(session_id, {"type": "stream_stopped"})

    async def close(self):
        await asyncio.gather(*(self.stop(sid) for sid in list(self.states)))

    async def reap_idle(self):
        from app.services.sessions import get_session

        while True:
            await asyncio.sleep(1)
            for session_id, state in list(self.states.items()):
                try:
                    await get_session(session_id, active=True)
                    if state.auth_token:
                        from app.core.auth import authenticate, check_ownership

                        principal = await authenticate(state.auth_token)
                        await check_ownership(session_id, principal.user)
                    expired = monotonic() - state.last_received > 60
                except Exception:
                    expired = True
                if expired:
                    await self.stop(session_id, expected=state)
                    continue
                for viewer_id, viewer in list(state.viewers.items()):
                    try:
                        from app.core.auth import authenticate, check_ownership

                        principal = await authenticate(viewer.auth_token)
                        await check_ownership(session_id, principal.user)
                    except Exception:
                        await close_viewer(state, viewer_id)


streams = Streams()


async def close_viewer(state, viewer_id):
    viewer = state.viewers.pop(viewer_id, None)
    if viewer:
        viewer.track.stop()
        await viewer.peer.close()


async def accept_offer(session_id, sdp, kind, auth_token=None):
    from aiortc import RTCPeerConnection, RTCSessionDescription
    from app.services.streaming.relay import VideoRelay
    from aiortc.mediastreams import MediaStreamError
    from app.services.streaming.ice import rtc_configuration
    import cv2

    state = streams.start(session_id, "webrtc")
    state.auth_token = auth_token
    peer = RTCPeerConnection(configuration=rtc_configuration())
    state.peer = peer

    async def sample_video(track):
        try:
            while streams.states.get(session_id) is state:
                frame = await track.recv()
                received = monotonic()
                streams.record_frame(state, received)
                state.video_width, state.video_height = frame.width, frame.height
                if received - state.last_detection_sampled < settings.detection_interval_seconds:
                    continue
                state.last_detection_sampled = received
                captured_at = now()

                def encode():
                    image = frame.to_ndarray(format="bgr24")
                    height, width = image.shape[:2]
                    scale = min(1.0, settings.max_image_side / max(height, width))
                    if scale < 1:
                        image = cv2.resize(image, (int(width * scale), int(height * scale)))
                    ok, data = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 85])
                    return data.tobytes() if ok else None

                content = await asyncio.to_thread(encode)
                if content and streams.states.get(session_id) is state:
                    state.latest = content
                    state.latest_at = captured_at
                    state.updated.set()
                    streams.enqueue_detection(state, content, captured_at)
        except (MediaStreamError, asyncio.CancelledError):
            pass
        except Exception:
            logger.exception("WebRTC video sampling failed")
        finally:
            track.stop()
            await streams.stop(session_id, expected=state)

    @peer.on("track")
    def on_track(track):
        if track.kind == "video" and state.video_track is None:
            state.video_track = track
            state.relay = VideoRelay(track)
            sample_track = state.relay.subscribe(buffer_size=1)
            state.readers.append(asyncio.create_task(sample_video(sample_track)))
        else:
            track.stop()

    @peer.on("connectionstatechange")
    async def on_state():
        if peer.connectionState in {"closed", "failed"}:
            await streams.stop(session_id, expected=state)

    try:
        peer.addTransceiver("video", direction="recvonly")
        prefer_h264(peer)
        await peer.setRemoteDescription(RTCSessionDescription(sdp=sdp, type=kind))
        if state.video_track is None:
            raise BackendError("Offer must include a sending video track", 422, "invalid_offer")
        answer = await peer.createAnswer()
        await peer.setLocalDescription(answer)
        return {"sdp": peer.localDescription.sdp, "type": peer.localDescription.type,
                "connection_id": state.connection_id}
    except BaseException:
        await streams.stop(session_id, expected=state)
        raise


async def accept_viewer_offer(session_id, sdp, kind, auth_token):
    from aiortc import RTCPeerConnection, RTCSessionDescription
    from app.services.streaming.ice import rtc_configuration

    state = streams.states.get(session_id)
    if state is None or state.video_track is None or state.relay is None:
        raise BackendError("No WebRTC camera is streaming for this session", 409, "stream_unavailable")
    if len(state.viewers) >= settings.max_stream_viewers:
        raise BackendError("Viewer capacity reached", 429, "viewer_capacity")
    peer = RTCPeerConnection(configuration=rtc_configuration())
    from app.services.streaming.preview import PreviewTrack

    track = PreviewTrack(state.relay.subscribe(buffer_size=3))
    viewer_id = str(uuid4())
    state.viewers[viewer_id] = ViewerState(peer=peer, track=track, auth_token=auth_token)

    @peer.on("connectionstatechange")
    async def on_state():
        if peer.connectionState in {"closed", "failed"}:
            await close_viewer(state, viewer_id)

    try:
        peer.addTransceiver("video", direction="recvonly")
        prefer_h264(peer)
        await peer.setRemoteDescription(RTCSessionDescription(sdp=sdp, type=kind))
        if not any(t.kind == "video" and t.mid is not None and t.direction in {"sendrecv", "recvonly"}
                   for t in peer.getTransceivers()):
            raise BackendError("Viewer offer must receive video", 422, "invalid_offer")
        peer.addTrack(track)
        await peer.setLocalDescription(await peer.createAnswer())
        if streams.states.get(session_id) is not state:
            raise BackendError("Camera disconnected during negotiation", 409, "stream_unavailable")
        return {"sdp": peer.localDescription.sdp, "type": peer.localDescription.type,
                "connection_id": viewer_id}
    except BaseException:
        await close_viewer(state, viewer_id)
        raise
