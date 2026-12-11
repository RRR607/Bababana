//! Дрібні спільні функції: час, випадкові байти, хеші.

use sha2::{Digest, Sha256};
use std::io::Read;
use time::{format_description::BorrowedFormatItem, macros::format_description, Duration, OffsetDateTime};

/// Фіксований формат часу: однакова довжина, тож рядки можна порівнювати як текст.
const TS: &[BorrowedFormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");

pub fn ts(t: OffsetDateTime) -> String {
    t.format(TS).expect("формат часу")
}

pub fn now() -> String {
    ts(OffsetDateTime::now_utc())
}

pub fn now_plus(d: Duration) -> String {
    ts(OffsetDateTime::now_utc() + d)
}

/// Криптографічно випадкові байти з ядра Linux.
pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut b))
        .expect("/dev/urandom недоступний");
    b
}

pub fn random_hex<const N: usize>() -> String {
    hex::encode(random_bytes::<N>())
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// Порівняння без витоку часу (для хешів паролів і токенів).
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Екранування тексту для HTML-сторінок сервера.
pub fn escape_html(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&#39;"),
            _ => o.push(c),
        }
    }
    o
}

/// Записати на диск саму теку (після створення чи перейменування файлу в ній), щоб файл не «зник» після
/// раптового вимкнення живлення. Помилки ігноруються — це додатковий захист.
pub fn fsync_dir(dir: &std::path::Path) {
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
}

pub fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_sort_as_text() {
        let a = ts(OffsetDateTime::UNIX_EPOCH + Duration::seconds(5));
        let b = ts(OffsetDateTime::UNIX_EPOCH + Duration::milliseconds(5500));
        assert_eq!(a.len(), b.len());
        assert!(a < b, "{a} < {b}");
    }

    #[test]
    fn sha256_known_value() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(is_sha256_hex(&sha256_hex(b"x")));
        assert!(!is_sha256_hex("../etc/passwd"));
    }
}
