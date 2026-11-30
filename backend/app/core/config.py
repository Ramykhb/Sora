from pathlib import Path
from typing import Literal
from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    app_env: str = "development"
    api_prefix: str = "/api/v1"
    # API_KEY is retained for old configuration files only; it grants no API access.
    api_key: SecretStr = SecretStr("local-development-only")
    auth_access_minutes: int = Field(default=15, ge=1, le=60)
    auth_refresh_days: int = Field(default=30, ge=1, le=90)
    auth_registration_enabled: bool = True
    auth_require_verified_email: bool = False
    brevo_api_key: SecretStr = SecretStr("")
    brevo_sender_email: str = ""
    brevo_sender_name: str = "Sora SOS"
    brevo_timeout_seconds: float = Field(default=10, ge=1, le=30)
    smtp_host: str = ""
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str = ""
    smtp_password: SecretStr = SecretStr("")
    smtp_from: str = ""
    smtp_security: Literal["starttls", "ssl", "none"] = "starttls"
    auth_public_url: str = "http://localhost:3000"

    cors_origins: list[str] = [
        "http://localhost:8081",
        "http://localhost:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/visual_assistant"
    auto_migrate: bool = False
    storage_backend: str = "s3"
    local_storage_dir: Path = BACKEND_ROOT / "data" / "objects"
    s3_endpoint_url: str = "http://localhost:9000"
    s3_bucket: str = "frames"
    s3_access_key: SecretStr = SecretStr("rustfsadmin")
    s3_secret_key: SecretStr = SecretStr("rustfsadmin")
    frame_retention_hours: int = Field(default=24, ge=1, le=168)
    cleanup_interval_seconds: int = Field(default=60, ge=1)
    message_retention_days: int = Field(default=30, ge=1, le=365)
    max_upload_mb: int = Field(default=15, ge=1, le=100)
    max_image_pixels: int = Field(default=20_000_000, ge=1000)
    max_image_side: int = Field(default=1920, ge=320, le=4096)
    min_sharpness: float = 20.0
    min_brightness: float = 5.0
    duplicate_hash_distance: int = Field(default=5, ge=0, le=64)
    sample_interval_seconds: float = Field(default=1.0, ge=0.25)
    live_defer_enrichment: bool = True
    detection_interval_seconds: float = Field(default=0.25, ge=0.1, le=5)
    detection_max_age_seconds: float = Field(default=2.0, ge=0.25, le=10)
    stop_sign_ocr_interval_seconds: float = Field(default=2, ge=1, le=60)
    stop_sign_ocr_max_age_seconds: float = Field(default=6, ge=1, le=15)
    detection_image_size: int = Field(default=320, ge=192, le=1280)
    detector_threads: int = Field(default=2, ge=1, le=8)
    depth_estimation_enabled: bool = True
    # Single-frame depth assumes a chest-height, roughly level phone camera.
    depth_camera_height_meters: float = Field(default=1.5, ge=0.5, le=2.5)
    depth_vertical_fov_degrees: float = Field(default=50, ge=20, le=100)
    max_pending_enrichments: int = Field(default=2, ge=1, le=10)
    enrichment_max_attempts: int = Field(default=3, ge=1, le=10)
    detection_watch_retention_days: int = Field(default=7, ge=1, le=30)
    watch_check_seconds: int = Field(default=10, ge=5, le=60)
    guided_search_seconds: int = Field(default=120, ge=15, le=300)
    guided_search_max_seconds: int = Field(default=300, ge=30, le=300)
    watch_batch_size: int = Field(default=3, ge=1, le=5)
    watch_max_duration_seconds: int = Field(default=14400, ge=3600, le=86400)
    enrichment_retry_seconds: float = Field(default=30, ge=1, le=3600)
    retrieval_min_similarity: float = Field(default=0.45, ge=0, le=1)
    recent_evidence_seconds: int = Field(default=15, ge=1)
    current_answer_timeout_seconds: float = Field(default=8, ge=0.1, le=30)
    retrieval_top_k: int = Field(default=3, ge=1, le=6)
    ollama_url: str = "http://localhost:11434"
    vision_model: str = "qwen2.5vl:3b"
    # Captioning needs scene context; OCR and storage retain max_image_side.
    vision_image_max_side: int = Field(default=448, ge=224, le=2048)
    gemini_enabled: bool = False
    gemini_api_key: SecretStr = SecretStr("")
    gemini_api_key_2: SecretStr = SecretStr("")
    gemini_api_key_3: SecretStr = SecretStr("")
    gemini_api_key_4: SecretStr = SecretStr("")
    gemini_api_key_5: SecretStr = SecretStr("")
    gemini_api_key_6: SecretStr = SecretStr("")
    gemini_api_key_7: SecretStr = SecretStr("")
    gemini_api_key_8: SecretStr = SecretStr("")
    gemini_api_key_9: SecretStr = SecretStr("")
    gemini_api_key_10: SecretStr = SecretStr("")
    gemini_api_key_11: SecretStr = SecretStr("")
    gemini_api_key_12: SecretStr = SecretStr("")
    gemini_obstacle_interval_seconds: float = Field(default=2, ge=1, le=60)
    gemini_model: str = Field(default="gemini-3.5-flash-lite", pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]{1,100}$")
    gemini_thinking_level: Literal["MINIMAL", "LOW", "MEDIUM", "HIGH"] = "MINIMAL"
    gemini_deadline_seconds: float = Field(default=5, ge=1, le=10)
    gemini_http_timeout_seconds: float = Field(default=4, ge=0.1, le=8)
    gemini_walking_max_age_seconds: float = Field(default=6, ge=1, le=10)
    object_finder_max_age_seconds: float = Field(default=6, ge=1, le=15)
    gemini_image_max_side: int = Field(default=1024, ge=320, le=2048)
    supertonic_enabled: bool = True
    supertonic_model_dir: Path = BACKEND_ROOT / "models" / "supertonic"
    supertonic_voice: str = Field(default="F1", pattern=r"^[FM][1-5]$")
    supertonic_steps: int = Field(default=8, ge=5, le=12)
    supertonic_threads: int = Field(default=0, ge=0, le=64)  # 0: up to six CPU threads.
    gemini_tts_enabled: bool = False
    gemini_tts_model: str = "gemini-3.8-flash-lite-tts"
    gemini_tts_fallback_model: str = "gemini-3.8-flash-tts"
    gemini_tts_voice: str = "Aoede"
    gemini_tts_timeout_seconds: float = Field(default=20, ge=1, le=60)
    google_place_api_key: SecretStr = SecretStr("")
    google_routes_api_key: SecretStr = SecretStr("")
    routes_timeout_seconds: float = Field(default=8, ge=1, le=20)
    groq_api_key: SecretStr = SecretStr("")
    groq_model: str = "openai/gpt-oss-20b"
    places_radius_meters: float = Field(default=5000, ge=100, le=50000)
    places_timeout_seconds: float = Field(default=8, ge=1, le=20)
    groq_timeout_seconds: float = Field(default=4, ge=1, le=10)
    embedding_model: str = "qwen3-embedding:0.6b"
    embedding_dimensions: Literal[1024] = 1024

    @field_validator("embedding_dimensions", mode="before")
    @classmethod
    def parse_embedding_dimensions(cls, value):
        # Environment variables are strings; Literal[1024] otherwise rejects "1024".
        return 1024 if isinstance(value, str) and value.strip() == "1024" else value

    model_timeout_seconds: int = 120
    model_threads: int = Field(default=2, ge=1, le=8)
    yolo_model: str = "yolo11n.pt"
    yolo_confidence: float = Field(default=0.35, ge=0, le=1)
    model_device: str = "cpu"
    whisper_model: str = "base"
    whisper_compute_type: str = "int8"
    max_audio_seconds: int = Field(default=60, ge=1, le=120)
    ocr_min_word_confidence: float = Field(default=60, ge=0, le=100)
    ocr_timeout_seconds: float = Field(default=4, ge=0.5, le=25)
    ocr_languages: str = "eng+fra+ara"
    ocr_engine: Literal["paddleocr", "tesseract"] = "paddleocr"
    paddle_ocr_model_dir: Path = BACKEND_ROOT / "models" / "paddleocr"
    paddle_ocr_python: str = ""
    ocr_threads: int = Field(default=2, ge=1, le=8)
    ocr_max_regions: int = Field(default=64, ge=1, le=256)
    espeak_binary: str = "espeak-ng"
    alert_cooldown_seconds: int = 30
    ice_servers: list[dict] = []
    turn_public_host: str = ""
    turn_public_urls: list[str] = []
    turn_internal_host: str = "turn"
    turn_shared_secret: SecretStr = SecretStr("")
    stream_preview_max_side: int = Field(default=1280, ge=320, le=1920)
    stream_preview_max_fps: int = Field(default=60, ge=5, le=60)
    stream_video_max_bitrate: int = Field(default=6_000_000, ge=500_000, le=20_000_000)
    max_stream_viewers: int = Field(default=8, ge=1, le=32)
    max_live_sessions: int = Field(default=4, ge=1, le=32)
    model_config = SettingsConfigDict(env_file=BACKEND_ROOT / ".env", extra="ignore")


settings = Settings()
