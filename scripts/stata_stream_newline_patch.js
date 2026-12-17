"use strict";

// Match the two read paths of the pinned client, including the Windows fallback.
// Leave last_pos advancement to the caller, and the final drain unbounded.
const header = "            def _read_content() -> tuple[str, int]:";
const decode = 'return data.decode("utf-8", errors="replace"), len(data)';
const active = `            while not done.is_set():
                chunk, chunk_bytes = await anyio.to_thread.run_sync(_read_content)`;
const trim = String.raw`        content = content.lstrip("\r\n")`;
const legacyReader = String.raw`            def _read_content(complete_lines_only: bool = False) -> tuple[str, int]:
                def _decode_complete(data):
                    if complete_lines_only and len(data) < 262144:
                        # Keep an unterminated line, including partial UTF-8, for the next poll.
                        data = data[:data.rfind(b"\n") + 1]
                    return data.decode("utf-8", "replace"), len(data)
`;
const reader = String.raw`            def _read_content(complete_lines_only: bool = False) -> tuple[str, int]:
                def _decode_complete(data):
                    if complete_lines_only:
                        end = data.rfind(b"\n") + 1
                        if end:
                            data = data[:end]
                        elif len(data) < 262144:
                            return "", 0
                        else:
                            # A single long row must make progress. Leave only an
                            # incomplete UTF-8 suffix for the next seek(last_pos).
                            import codecs
                            return codecs.utf_8_decode(data, "replace", False)
                    return data.decode("utf-8", "replace"), len(data)
`;
// Stripping a tag-only header from the first chunk must preserve the last
// line's terminator. splitlines() followed by a newline join lost one LF.
const splitHeader = `        if strip_leading_boilerplate:
            lines = content.splitlines()
            lead = 0`;
const joinHeader = String.raw`            if lead:
                content = "\n".join(lines[lead:])`;
const pairs = [
  [splitHeader, splitHeader.replace("splitlines()", "splitlines(keepends=True)"), 1],
  [joinHeader, joinHeader.replace('"\\n"', '""'), 1],
  [header, reader, 1],
  ...[20, 32].map(width => [" ".repeat(width) + decode, " ".repeat(width) + "return _decode_complete(data)", 1]),
  [active, active.replace("(_read_content)", "(_read_content, True)"), 1],
  [trim, "        if strip_leading_boilerplate:\n    " + trim, 1],
];

function patchClient(source) {
  if (source.includes(legacyReader)) source = source.replace(legacyReader, () => reader);
  for (const [before, after, count] of pairs) {
    // Count entire lines so the conditional trim is distinct from the original.
    const matches = part => source.split("\n" + part + "\n").length - 1;
    if (matches(after) === count && !matches(before)) continue;
    if (matches(before) !== count || matches(after)) throw new Error("unexpected stream anchor " + before);
    source = source.replace("\n" + before + "\n", () => "\n" + after + "\n");
  }
  return source;
}
module.exports = { patchClient };
