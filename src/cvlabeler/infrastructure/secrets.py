"""Cifrado en reposo de secretos salientes (API keys de modelos) con AES-256-GCM.

Formato guardado: ``enc:v1:`` + base64url(nonce de 12 bytes + texto cifrado + tag de 16 bytes).
La clave de 32 bytes viene de ENCRIPTION_SECRET_KEY (base64 o hexadecimal). El contexto
(``purpose``) se usa como datos asociados, así un valor cifrado no sirve en otra columna.
"""
import base64
import binascii
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from cvlabeler.config import ENCRIPTION_SECRET_KEY

PREFIX = "enc:v1:"
NONCE_BYTES = 12
MODEL_API_KEY = "models.api_key"


class SecretKeyMissingError(ValueError):
    pass


class SecretDecryptionError(ValueError):
    pass


def parse_key(raw: str) -> bytes:
    """Interpreta la clave como 64 caracteres hexadecimales o base64 (estándar o URL) de 32 bytes."""
    value = raw.strip()
    if len(value) == 64:
        try:
            return bytes.fromhex(value)
        except ValueError:
            pass
    for decode in (base64.b64decode, base64.urlsafe_b64decode):
        try:
            key = decode(value + "=" * (-len(value) % 4))
        except (binascii.Error, ValueError):
            continue
        if len(key) == 32:
            return key
    raise ValueError(
        "ENCRIPTION_SECRET_KEY debe ser una clave aleatoria de 32 bytes en base64 o hexadecimal "
        "(genera una con: openssl rand -base64 32)"
    )


KEY = parse_key(ENCRIPTION_SECRET_KEY) if ENCRIPTION_SECRET_KEY else None


def is_encrypted(value: str | None) -> bool:
    return bool(value) and value.startswith(PREFIX)


def encrypt_secret(plain: str, purpose: str = MODEL_API_KEY) -> str:
    if KEY is None:
        raise SecretKeyMissingError("Configura ENCRIPTION_SECRET_KEY en el servidor para guardar API keys cifradas")
    nonce = os.urandom(NONCE_BYTES)
    sealed = AESGCM(KEY).encrypt(nonce, plain.encode(), purpose.encode())
    return PREFIX + base64.urlsafe_b64encode(nonce + sealed).decode()


def decrypt_secret(stored: str | None, purpose: str = MODEL_API_KEY) -> str | None:
    """Devuelve el secreto en claro. Los valores heredados sin cifrar (antes de migrarlos) se devuelven tal cual."""
    if not stored:
        return None
    if not is_encrypted(stored):
        return stored
    if KEY is None:
        raise SecretDecryptionError("La API key está cifrada pero falta ENCRIPTION_SECRET_KEY en el servidor")
    try:
        blob = base64.urlsafe_b64decode(stored[len(PREFIX):])
        return AESGCM(KEY).decrypt(blob[:NONCE_BYTES], blob[NONCE_BYTES:], purpose.encode()).decode()
    except (InvalidTag, binascii.Error, ValueError) as error:
        raise SecretDecryptionError(
            "No se pudo descifrar la API key: ENCRIPTION_SECRET_KEY no coincide con la usada al guardarla o el valor está dañado"
        ) from error
