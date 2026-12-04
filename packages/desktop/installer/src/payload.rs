//! payload 格式（scripts/build-installer.mjs 写，这里读）：
//!
//! ```text
//! "G3PK" | u64 LE 解压后总字节数 | u32 LE 文件数 | deflate(
//!     重复 文件数 次：u16 LE 路径长度 | 路径（UTF-8，/ 分隔）| u64 LE 文件长度 | 文件内容
//! )
//! ```
use flate2::read::DeflateDecoder;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

const MAGIC: &[u8; 4] = b"G3PK";

fn header(data: &[u8]) -> io::Result<(u64, u32)> {
    if data.len() < 16 || &data[..4] != MAGIC {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "bad payload header"));
    }
    let total = u64::from_le_bytes(data[4..12].try_into().unwrap());
    let count = u32::from_le_bytes(data[12..16].try_into().unwrap());
    Ok((total, count))
}

pub fn total_size(data: &[u8]) -> io::Result<u64> {
    header(data).map(|(t, _)| t)
}

fn safe_join(root: &Path, rel: &str) -> io::Result<PathBuf> {
    let rel_path = Path::new(rel);
    if rel.is_empty() || rel_path.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("bad path in payload: {rel}")));
    }
    Ok(root.join(rel_path))
}

pub fn extract(data: &[u8], root: &Path, mut progress: impl FnMut(u64, &str)) -> io::Result<()> {
    let (total, count) = header(data)?;
    let mut z = DeflateDecoder::new(&data[16..]);
    let mut done = 0u64;
    let mut buf = vec![0u8; 256 * 1024];
    for _ in 0..count {
        let mut b2 = [0u8; 2];
        z.read_exact(&mut b2)?;
        let mut name = vec![0u8; u16::from_le_bytes(b2) as usize];
        z.read_exact(&mut name)?;
        let name = String::from_utf8(name).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "bad utf8"))?;
        let mut b8 = [0u8; 8];
        z.read_exact(&mut b8)?;
        let mut left = u64::from_le_bytes(b8);

        let dest = safe_join(root, &name)?;
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        // 先写到 .part 再改名：中途失败也不会留下半截的 exe 冒充装好了。
        let tmp = dest.with_extension("g3part");
        {
            let mut out = io::BufWriter::new(std::fs::File::create(&tmp)?);
            while left > 0 {
                let n = (left as usize).min(buf.len());
                z.read_exact(&mut buf[..n])?;
                out.write_all(&buf[..n])?;
                left -= n as u64;
                done += n as u64;
                progress(done, &name);
            }
            out.flush()?;
        }
        if dest.exists() {
            std::fs::remove_file(&dest)?;
        }
        std::fs::rename(&tmp, &dest)?;
        progress(done, &name);
    }
    progress(total, "");
    Ok(())
}
