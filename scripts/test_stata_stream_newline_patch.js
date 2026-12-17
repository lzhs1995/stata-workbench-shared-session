"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { patchClient } = require("./stata_stream_newline_patch");
const legacy = fs.readFileSync(path.join(__dirname, "../tests/fixtures/stata_stream_smcl.legacy.py"), "utf8");
const fixture = legacy + String.raw`
def clean(content, strip_leading_boilerplate):
    if content:
        if strip_leading_boilerplate:
            lines = content.splitlines()
            lead = 0
            while lead < len(lines) and lines[lead].strip() in ("", "{res}"):
                lead += 1
            if lead:
                content = "\n".join(lines[lead:])
        content = content.lstrip("\r\n")
    return content
`;
const patched = patchClient(fixture);
assert.equal(patchClient(patched), patched);
assert.throws(() => patchClient(fixture + fixture), /unexpected stream anchor/);
assert.throws(() => patchClient(fixture.replace("_read_content()", "_other()")), /unexpected stream anchor/);
assert.throws(() => patchClient(fixture.replace("lines[lead:]", "lines[1:]")), /unexpected stream anchor/);
assert.ok(patched.includes("run_sync(_read_content, True)"));
assert.ok(patched.includes("run_sync(_read_content)"));
const reader = patched.slice(patched.indexOf("            def _read_content"), patched.indexOf("            while not done.is_set():"));
const program = String.raw`
import io, textwrap
from types import SimpleNamespace
last_pos = 0
smcl_path = "fixture.smcl"
exec(textwrap.dedent(${JSON.stringify(reader)}))
${patched.slice(patched.indexOf("def clean("))}
assert clean("\r\n\nS4A", False) == "\r\n\nS4A"
assert clean("\r\n\nS4A", True) == "S4A"
# A tag-only first line selects the actual header removal branch. In the
# old cleaner the last record of this chunk merged with the next one.
for newline in ("\n", "\r\n"):
    for count in (3071, 1978, 4358):
        rows = "".join(f"S4A|{i:06}|中文|" + "X"*46 + newline for i in range(1,count+1))
        tail = "S4A|next" + newline
        assert clean("{res}" + newline + rows, True) + clean(tail, False) == rows + tail
    assert clean("{res}" + newline + "unterminated", True) == "unterminated"
    assert clean("{res}" + newline, True) == ""
def open(*args):
    if windows: raise PermissionError
    return io.BytesIO(raw)
def is_windows(): return windows
subprocess = SimpleNamespace(run=lambda *a, **kw: SimpleNamespace(stdout=raw))
for windows in (False, True):
    original = "S4A|中文\r\nS4A|后续\n尾行".encode()
    for cut in range(len(original)+1):
        raw, last_pos = original[:cut], 0
        a, n = _read_content(True)
        assert n == raw.rfind(b"\n") + 1
        raw, last_pos = original, n
        b, n = _read_content(True)
        last_pos += n
        c, n = _read_content()
        assert (a + b + c).encode() == original and last_pos + n == len(original)
    for size in (262144, 1048576, 2097152):
        original = (b"S4A|01234567890\n" * (size // 16))
        assert len(original) == size
        last_pos, result = 0, bytearray()
        for cut in range(65535, size, 65536):
            raw = original[:cut]
            chunk, n = _read_content(True)
            result.extend(clean(chunk, last_pos == 0).encode())
            last_pos += n
        raw = original
        chunk, n = _read_content()
        result.extend(clean(chunk, False).encode())
        assert last_pos + n == size and result == original
    for cut in (262143, 262144, 262145, 1048576, 2097152):
        for char in ("é", "中", "💡"):
            for partial in range(1, len(char.encode())):
                for prefix in (b"", b"row\n" * (cut // 4 - 2)):
                    original = prefix + b"x" * (cut - partial - len(prefix)) + char.encode() + b"tail"
                    raw, last_pos = original[:cut], 0
                    a, n = _read_content(True)
                    assert n == (len(prefix) if prefix else (cut - partial if cut >= 262144 else 0))
                    raw, last_pos = original, n
                    b, m = _read_content()
                    assert n+m == len(original) and (a+b).encode() == original
    raw, last_pos = b"x"*262144, 0
    assert _read_content(True)[1] == len(raw)
`;
const result = spawnSync(process.env.STATA_PATCH_TEST_PYTHON || "python3", ["-I", "-B", "-"], {input:program, encoding:"utf8"});
assert.equal(result.status, 0, result.stderr);
console.log("STREAM_NEWLINE_PASS LF CRLF UTF8 Windows final-drain");
