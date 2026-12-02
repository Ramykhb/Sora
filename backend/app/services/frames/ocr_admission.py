from contextlib import contextmanager
from threading import Lock

from app.core.errors import BackendError


class OCRAdmission:
    """One worker at a time. Routine work cannot overtake a waiting reader."""

    def __init__(self):
        self.lock = Lock()
        self._guard = Lock()
        self._readers = 0

    @contextmanager
    def slot(self, timeout, *, wait=True, explicit=False):
        with self._guard:
            if not explicit and self._readers:
                raise BackendError("OCR is busy; try again", 503, "ocr_busy")
            if explicit:
                self._readers += 1
        acquired = False
        try:
            acquired = self.lock.acquire(timeout=timeout) if wait else self.lock.acquire(blocking=False)
            with self._guard:
                if not acquired or (not explicit and self._readers):
                    raise BackendError("OCR is busy; try again", 503, "ocr_busy")
            yield
        finally:
            with self._guard:
                if explicit:
                    self._readers -= 1
            if acquired:
                self.lock.release()
