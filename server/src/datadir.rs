//! Тека даних і позначка диска даних.
//!
//! Дані журналу лежать на окремому диску (SSD), система — на SD-карті. Якщо після перезавантаження SSD не
//! змонтувався, тека даних виявиться порожньою текою на SD-карті — і сервер створив би там нову порожню базу:
//! лікарі почали б вносити дослідження «в інший журнал» на карту. Щоб цього не сталося, у справжній теці даних
//! лежить файл-позначка `.ct-data`; без неї сервер, копії й команди відмовляються працювати.
//! Позначку створює `ct-server init-data` (його викликає install.sh) або `ct-server restore`.

use serde_json::json;
use std::{os::unix::fs::MetadataExt, path::Path};

pub const MARKER: &str = ".ct-data";

/// Перевірка перед будь-якою роботою з даними.
pub fn check(data: &Path) -> anyhow::Result<()> {
    if !data.is_dir() {
        anyhow::bail!(
            "теки даних {} немає. Якщо дані на SSD — перевірте, що він підключений і змонтований (findmnt {}). \
             Нова установка: ct-server --data {} init-data",
            data.display(),
            data.parent().unwrap_or(data).display(),
            data.display()
        );
    }
    if !data.join(MARKER).exists() {
        anyhow::bail!(
            "у теці {} немає позначки диска даних ({MARKER}) — схоже, SSD не змонтовано і це порожня тека на SD-карті. \
             Змонтуйте SSD і перезапустіть службу. Якщо це справді нова тека даних: ct-server --data {} init-data",
            data.display(),
            data.display()
        );
    }
    Ok(())
}

/// Чи на тому самому диску, що й система (корінь «/»).
pub fn on_root_disk(p: &Path) -> bool {
    let probe = std::iter::successors(Some(p), |x| x.parent()).find(|x| x.exists());
    match (probe.and_then(|x| std::fs::metadata(x).ok()), std::fs::metadata("/").ok()) {
        (Some(a), Some(b)) => a.dev() == b.dev(),
        _ => false,
    }
}

/// Позначити теку як теку даних журналу. Наявну базу «усиновлює»; на системному диску — лише з `allow_root`.
pub fn init(data: &Path, allow_root: bool) -> anyhow::Result<bool> {
    if data.join(MARKER).exists() {
        return Ok(false);
    }
    if on_root_disk(data) && !allow_root {
        anyhow::bail!(
            "тека {} на тому ж диску, що й система (SD-карта). Дані журналу мають бути на SSD: змонтуйте його \
             (напр. у /srv/ct) і вкажіть теку на ньому. Свідомо на системному диску — додайте --allow-root-disk",
            data.display()
        );
    }
    std::fs::create_dir_all(data)?;
    let host = std::fs::read_to_string("/etc/hostname").unwrap_or_default().trim().to_string();
    let m = json!({"created_at": crate::util::now(), "host": host, "id": crate::util::random_hex::<8>()});
    let p = data.join(MARKER);
    std::fs::write(&p, serde_json::to_vec_pretty(&m)?)?;
    std::fs::File::open(&p)?.sync_all()?;
    crate::util::fsync_dir(data);
    Ok(true)
}
