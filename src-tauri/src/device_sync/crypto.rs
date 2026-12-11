//! End-to-end encryption (AES-256-GCM) and domain-separated key derivation for public relay sync.
//! The relay never receives `group_key` or `enc_key`; it only sees `auth_token` and opaque ciphertexts.
use super::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey},
    rand::{SecureRandom, SystemRandom},
};
use sha2::{Digest, Sha256};

pub(super) fn generate_group_key() -> Result<[u8; 32]> {
    let mut key = [0u8; 32];
    SystemRandom::new()
        .fill(&mut key)
        .map_err(|_| "sync-crypto-error")?;
    Ok(key)
}

pub(super) fn generate_device_id() -> Result<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "sync-identity-error")?;
    Ok(hex(&bytes))
}

pub(super) fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub(super) fn derive_auth_token(group_key: &[u8; 32], group_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"repeaty-relay-auth/v1\0");
    hasher.update(group_key);
    hasher.update(b"\0");
    hasher.update(group_id.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub(super) fn derive_enc_key(group_key: &[u8; 32], group_id: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(b"repeaty-relay-enc/v1\0");
    hasher.update(group_key);
    hasher.update(b"\0");
    hasher.update(group_id.as_bytes());
    hasher.finalize().into()
}

pub(super) fn derive_object_key(enc_key: &[u8; 32], kind: &str, id: &str, hash: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"repeaty-relay-obj/v1\0");
    hasher.update(enc_key);
    hasher.update(b"\0");
    hasher.update(kind.as_bytes());
    hasher.update(b"\0");
    hasher.update(id.as_bytes());
    hasher.update(b"\0");
    hasher.update(hash.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub(super) fn event_aad(group_id: &str, device_id: &str, sequence: u64) -> Vec<u8> {
    format!("repeaty-sync-event/v1\0{group_id}\0{device_id}\0{sequence}").into_bytes()
}

pub(super) fn object_meta_aad(group_id: &str, object_key: &str) -> Vec<u8> {
    format!("repeaty-sync-obj-meta/v1\0{group_id}\0{object_key}").into_bytes()
}

pub(super) fn object_chunk_aad(group_id: &str, object_key: &str, offset: u64) -> Vec<u8> {
    format!("repeaty-sync-obj-chunk/v1\0{group_id}\0{object_key}\0{offset}").into_bytes()
}

/// Canonical JSON serialization with UTF-16 code unit key ordering matching JS `Array.prototype.sort()`.
pub(super) fn canonical_json(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            let mut out = String::from("{");
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(key).expect("json key string"));
                out.push(':');
                out.push_str(&canonical_json(&map[key]));
            }
            out.push('}');
            out
        }
        serde_json::Value::Array(items) => {
            let mut out = String::from("[");
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&canonical_json(item));
            }
            out.push(']');
            out
        }
        _ => serde_json::to_string(value).expect("json scalar"),
    }
}

pub(super) fn derive_deterministic_nonce(
    enc_key: &[u8; 32],
    aad: &[u8],
    plaintext: &[u8],
) -> [u8; NONCE_LEN] {
    let plaintext_hash = Sha256::digest(plaintext);
    let mut hasher = Sha256::new();
    hasher.update(b"repeaty-sync-nonce/v1\0");
    hasher.update(enc_key);
    hasher.update(b"\0");
    hasher.update(aad);
    hasher.update(b"\0");
    hasher.update(plaintext_hash);
    let digest = hasher.finalize();
    let mut nonce = [0u8; NONCE_LEN];
    nonce.copy_from_slice(&digest[..NONCE_LEN]);
    nonce
}

pub(super) fn encrypt_deterministic(
    enc_key: &[u8; 32],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(String, String)> {
    let unbound = UnboundKey::new(&AES_256_GCM, enc_key).map_err(|_| "sync-crypto-error")?;
    let key = LessSafeKey::new(unbound);
    let nonce_bytes = derive_deterministic_nonce(enc_key, aad, plaintext);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = plaintext.to_vec();
    key.seal_in_place_append_tag(nonce, Aad::from(aad), &mut in_out)
        .map_err(|_| "sync-crypto-error")?;
    Ok((STANDARD.encode(nonce_bytes), STANDARD.encode(in_out)))
}

#[cfg(test)]
pub(super) fn encrypt(
    enc_key: &[u8; 32],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<(String, String)> {
    let unbound = UnboundKey::new(&AES_256_GCM, enc_key).map_err(|_| "sync-crypto-error")?;
    let key = LessSafeKey::new(unbound);
    let mut nonce_bytes = [0u8; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut nonce_bytes)
        .map_err(|_| "sync-crypto-error")?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = plaintext.to_vec();
    key.seal_in_place_append_tag(nonce, Aad::from(aad), &mut in_out)
        .map_err(|_| "sync-crypto-error")?;
    Ok((STANDARD.encode(nonce_bytes), STANDARD.encode(in_out)))
}

pub(super) fn decrypt(
    enc_key: &[u8; 32],
    aad: &[u8],
    nonce_b64: &str,
    ciphertext_b64: &str,
) -> Result<Vec<u8>> {
    let nonce_vec = STANDARD
        .decode(nonce_b64)
        .map_err(|_| "sync-decryption-failed")?;
    let nonce_bytes: [u8; NONCE_LEN] =
        nonce_vec.try_into().map_err(|_| "sync-decryption-failed")?;
    let mut in_out = STANDARD
        .decode(ciphertext_b64)
        .map_err(|_| "sync-decryption-failed")?;
    let unbound = UnboundKey::new(&AES_256_GCM, enc_key).map_err(|_| "sync-crypto-error")?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let plaintext = key
        .open_in_place(nonce, Aad::from(aad), &mut in_out)
        .map_err(|_| "sync-decryption-failed")?;
    Ok(plaintext.to_vec())
}
