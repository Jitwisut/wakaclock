use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

/// Shared incremental JSONL reader for the per-agent parsers (`codex.rs`, `claude.rs`).
/// Resumes from a byte offset rather than re-parsing the whole file on every cycle, and
/// never fails the whole read on one oversized line (plan.md 8.4: "Cap individual
/// record size and batch work").
pub(super) struct JsonlCursorReader {
    reader: BufReader<File>,
    offset: u64,
}

pub(super) struct LineRead {
    /// Empty when `too_large` is true.
    pub text: String,
    pub too_large: bool,
    /// Byte offset at which this complete line started. Callers that need to
    /// resume a multi-record operation can rewind to this boundary without
    /// ever seeking into the middle of a JSONL record.
    pub offset_before: u64,
    pub offset_after: u64,
}

impl JsonlCursorReader {
    pub(super) fn open(path: &Path, start_offset: u64) -> io::Result<Self> {
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(start_offset))?;
        Ok(Self {
            reader: BufReader::new(file),
            offset: start_offset,
        })
    }

    /// Reads one `\n`-terminated line. Returns `Ok(None)` at EOF, including a trailing
    /// partial line with no newline yet (a writer mid-append) — the offset is left
    /// pointing before that partial line so the next call re-reads it once complete.
    pub(super) fn next_line(&mut self, max_bytes: usize) -> io::Result<Option<LineRead>> {
        let start_offset = self.offset;
        let mut buf = Vec::new();
        let mut bytes = 0usize;
        loop {
            let available = self.reader.fill_buf()?;
            if available.is_empty() {
                if bytes != 0 {
                    self.reader.seek(SeekFrom::Start(start_offset))?;
                }
                return Ok(None);
            }
            let newline = available.iter().position(|byte| *byte == b'\n');
            let content_len = newline.unwrap_or(available.len());
            let keep = content_len.min(max_bytes.saturating_sub(buf.len()));
            buf.extend_from_slice(&available[..keep]);
            bytes += content_len;
            self.reader
                .consume(content_len + usize::from(newline.is_some()));
            if newline.is_some() {
                break;
            }
        }
        self.offset = start_offset + bytes as u64 + 1;
        let too_large = bytes > max_bytes;
        let text = if too_large {
            String::new()
        } else {
            String::from_utf8_lossy(&buf).into_owned()
        };
        Ok(Some(LineRead {
            text,
            too_large,
            offset_before: start_offset,
            offset_after: self.offset,
        }))
    }

    /// Stream a complete oversized record into a type that ignores large fields.
    pub(super) fn decode_oversized<T: serde::de::DeserializeOwned>(
        &mut self,
        line: &LineRead,
    ) -> io::Result<Option<T>> {
        debug_assert!(line.too_large && line.offset_after == self.offset);
        self.reader.seek(SeekFrom::Start(line.offset_before))?;
        let parsed = serde_json::from_reader(
            (&mut self.reader).take(line.offset_after - line.offset_before),
        );
        self.reader.seek(SeekFrom::Start(self.offset))?;
        Ok(parsed.ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn unique_temp_path(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wakaclock-core-jsonl-test-{}-{name}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir.join(format!("{name}.jsonl"))
    }

    #[test]
    fn reads_lines_and_advances_offset() {
        let path = unique_temp_path("basic");
        std::fs::write(&path, "one\ntwo\nthree\n").unwrap();

        let mut reader = JsonlCursorReader::open(&path, 0).unwrap();
        let first = reader.next_line(1024).unwrap().unwrap();
        assert_eq!(first.text, "one");
        let second = reader.next_line(1024).unwrap().unwrap();
        assert_eq!(second.text, "two");

        let mut resumed = JsonlCursorReader::open(&path, second.offset_after).unwrap();
        let third = resumed.next_line(1024).unwrap().unwrap();
        assert_eq!(third.text, "three");
        assert!(resumed.next_line(1024).unwrap().is_none());
    }

    #[test]
    fn skips_oversized_lines_without_returning_their_text() {
        let path = unique_temp_path("oversized");
        std::fs::write(&path, "short\nthis-line-is-too-long\nok\n").unwrap();

        let mut reader = JsonlCursorReader::open(&path, 0).unwrap();
        let first = reader.next_line(1024).unwrap().unwrap();
        assert_eq!(first.text, "short");
        let second = reader.next_line(5).unwrap().unwrap();
        assert!(second.too_large);
        assert!(second.text.is_empty());
        let third = reader.next_line(1024).unwrap().unwrap();
        assert_eq!(third.text, "ok");
    }

    #[test]
    fn does_not_consume_a_trailing_line_with_no_newline_yet() {
        let path = unique_temp_path("partial");
        std::fs::write(&path, "complete\nincomplete-no-newline").unwrap();

        let mut reader = JsonlCursorReader::open(&path, 0).unwrap();
        let first = reader.next_line(1024).unwrap().unwrap();
        assert_eq!(first.text, "complete");
        assert!(reader.next_line(1024).unwrap().is_none());

        // Simulate the writer finishing the line later.
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(file).unwrap();
        let mut resumed = JsonlCursorReader::open(&path, first.offset_after).unwrap();
        let second = resumed.next_line(1024).unwrap().unwrap();
        assert_eq!(second.text, "incomplete-no-newline");
    }
}
