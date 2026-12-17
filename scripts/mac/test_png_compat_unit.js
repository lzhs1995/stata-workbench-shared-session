#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const {
  transformDoSource,
  validatePngBuffer,
  convertSvgToRaster,
  hasRasterGraphExport,
  findResidualRasterExports,
  PNG_SIGNATURE,
  defaultHelperScript,
} = require("./png_compat_transform");

const fixtures = path.join(__dirname, "fixtures");
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log("PASS", name);
  } catch (e) {
    failed++;
    console.error("FAIL", name, e && e.message || e);
  }
}

check("named exports restore the previous graph only after successful display", () => {
  for (const fmt of ["png", "svg", "pdf"]) {
    const src = `quietly graph export "out.${fmt}", name(g1) replace\n`;
    const { code, ok } = transformDoSource(src, { platform: "darwin" });
    assert.ok(ok, code);
    assert.match(code, /^local __wb_gn_[a-f0-9]{8} g1\n/);
    assert.doesNotMatch(code, /curgraph|__wb_prev_g|__wb_exp_rc/);
    assert.match(code, /_return hold[\s\S]+== 693 \{[\s\S]+graph dir, memory[\s\S]+checksum .*\.__wb_cur_[a-f0-9]{8}\.svg[\s\S]+graph display `__wb_gn_\w+'\s+if _rc == 0 \{\s+capture quietly graph export [^\n]+\n\s+local __wb_rc_\w+ = _rc/);
    assert.match(code, /foreach __wb_g_\w+ of local __wb_fl_\w+[\s\S]+graph display `__wb_g_\w+'[\s\S]+r\(checksum\).*r\(filelen\)[\s\S]+continue, break[\s\S]+prior active graph focus could not be restored[\s\S]+_return restore/);
    assert.doesNotMatch(code.slice(code.indexOf("foreach"),code.indexOf("_return restore")), /local __wb_rc_/);
    assert.match(code, /mata: exit\(\(`(__wb_rc_\w+)', _stata\("macro drop _\1"\)\)\[1\]\)/);
    assert.deepEqual(findResidualRasterExports(code), []);
    assert.equal(transformDoSource(code, { platform: "darwin" }).code, code);
  }
});

check("missing named graph keeps the native failure and skips conversion", () => {
  const { code } = transformDoSource('capture graph export "g.png", name(missing) replace', { platform: "darwin" });
  assert.match(code, /local __wb_gn_\w+ missing[\s\S]+graph display `__wb_gn_\w+'\s+if _rc == 0 \{/);
  assert.match(code, /if `__wb_rc_\w+' == 0 \{[\s\S]+shell \/bin\/sh/);
  assert.match(code, /capture mata: exit\(\(`(__wb_rc_\w+)', _stata\("macro drop _\1"\)\)\[1\]\)$/);
});

check("quoted and dynamic name bind once before private locals", () => {
  const ids = new Set();
  for (const expr of ['g1','"g1"',"`\"g1\"'", "`__wb_prev_g'"]) {
    const {code} = transformDoSource(`graph export "x.png", name(${expr}) replace`, {platform:"darwin"});
    const [,id,value] = code.match(/^local __wb_gn_([a-f0-9]{8}) (.*)\n/);
    assert.equal(value, expr.includes("__wb_prev_g") ? expr : "g1");
    assert.ok(code.includes(`st_isname(st_local("__wb_gn_${id}"))`));
    assert.ok(code.includes(`capture macro drop ___wb_gn_${id}`));
    assert.ok(!ids.has(id)); ids.add(id);
    assert.doesNotMatch(code, /local __wb_prev_g|local __wb_exp_rc|graph display "/);
  }
});

check("graph and document commands preserve quoted whitespace and distinct sibling names", () => {
  for (const [left, right] of [['"', '"'], ["'", "'"], ['`"', "\"'"]]) {
    for (const gap of ["  ", "\t", " \t  "]) {
      const name = `a${gap}b`;
      const token = ext => left + name + "." + ext + right;
      for (const ext of ["png", "jpg", "svg", "pdf"]) {
        const command = `capture  graph\texport ///\n  ${token(ext)}, name(g1) replace`;
        const r = transformDoSource(command, { platform: "darwin" });
        assert.ok(r.ok && r.transformed, command);
        assert.strictEqual(r.replacements[0].pathInner, name + "." + ext);
        assert.ok(r.code.includes(token(ext)) && !r.code.includes("a b."));
        assert.deepStrictEqual(findResidualRasterExports(r.code), []);
      }
      const command = `putdocx  image ${token("png")}\nputdocx\tsave ///\n ${token("docx")}, replace`;
      const r = transformDoSource(command, { platform: "darwin" });
      assert.ok(r.ok && r.transformed, command);
      assert.ok(r.code.includes(`|path=${name}.png|`));
      assert.ok(r.code.includes(`--docx ${token("docx")}`));
      assert.ok(r.code.split("\n").some(s => s.includes("putdocx") && s.includes(token("docx"))));
      assert.ok(!r.code.includes("a b."));
    }
  }
});

check("failed captured saves skip document injection and preserve the original return code", () => {
  const src = 'capture putdocx save "a  b.docx"';
  const { code } = transformDoSource(src, { platform: "darwin" });
  assert.match(code, /capture putdocx save "a  b\.docx"\nlocal (__wb_doc_\w+) = _rc\nif `\1' == 0 \{\nshell .* --docx "a  b\.docx"[\s\S]+\n\}\ncapture mata: exit\(\(`\1', _stata\("macro drop _\1"\)\)\[1\]\)$/);
});

check("all temporary graph locals are dropped at the caller level", () => {
  const { code } = transformDoSource('capture graph export "x.png", name(g1)', { platform: "darwin" });
  const locals = new Set(code.match(/__wb_(?:gn|rc|ck|fl|g|found|hold)_[a-f0-9]{8}/g));
  assert.strictEqual(locals.size, 7);
  const drops = Array.from(code.matchAll(/macro drop _(\w+)/g), m => m[1]);
  assert.deepStrictEqual(drops.sort(), [...locals].sort());
});

check("raster replace is opt-in, including unnamed and captured exports", () => {
  for (const fmt of ["png", "jpg"]) for (const name of ["", "name(g1)"]) for (const cap of ["", "capture "]) {
    const src = `${cap}graph export "out.${fmt}", ${name}`;
    const gen = tail => transformDoSource(src + tail, {platform:"darwin"}).code;
    const no = gen(""), yes = gen(" replace");
    assert.ok(no.includes(`\n    ${cap}confirm new file "out.${fmt}"`));
    assert.ok(no.indexOf("confirm new file") < no.indexOf("graph export"));
    assert.ok(!no.includes("--replace") && yes.includes("--replace") && !yes.includes("confirm new file"));
    assert.match(no, /--svg .*\.__wb_([0-9a-f]{8})\.svg" .*--marker .*\.__wb_\1\.__pngcompat_ok"[\s\S]+erase .*\.__wb_\1\.svg"\ncapture erase .*\.__wb_\1\.__pngcompat_ok"/);
  }
});

check("non-darwin no-op", () => {
  const src = fs.readFileSync(path.join(fixtures, "simple_png_export.do"), "utf8");
  const r = transformDoSource(src, { platform: "win32" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, false);
  assert.strictEqual(r.code, src);
});

check("simple png rewrite uses sh helper + confirm", () => {
  const src = fs.readFileSync(path.join(fixtures, "simple_png_export.do"), "utf8");
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, true);
  assert.ok(r.code.includes("as(svg)"), r.code);
  assert.ok(r.code.includes("png_compat_sips.sh"), r.code);
  assert.ok(r.code.includes("/bin/sh"), r.code);
  assert.ok(r.code.includes("confirm file"), r.code);
  assert.match(r.code, /local __wb_rc_\w+ 693/);
  assert.ok(/\.__wb_[a-f0-9]{8}\.svg/.test(r.code), r.code);
  assert.ok(!/graph export\s+"out\/simple\.png"/i.test(r.code));
  // erase only after confirms (on both success and failure)
  const eraseIdx = r.code.indexOf("capture erase");
  const confIdx = r.code.indexOf("confirm file");
  assert.ok(eraseIdx > confIdx);
});

check("macro path opaque rewrite", () => {
  const src = 'graph export "${figdir}/doc_fig_`i\'.png", name(doc_fig_`i\') replace width(1200)\n';
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, true);
  assert.match(r.code, /\$\{figdir\}\/doc_fig_`i'\.png\.__wb_[a-f0-9]{8}\.svg/);
  assert.match(r.code, /local __wb_gn_\w+ doc_fig_`i'/);
  assert.ok(r.code.includes("--width 1200"));
});

check("block comment does not poison file", () => {
  const src = '/* graph export "x.png", replace */\nscatter y x\ngraph export "y.png", replace\n';
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, true);
  assert.strictEqual(r.replacements.length, 1);
});

check("star comment line ignored", () => {
  const src = '* graph export "x.png", replace\ngraph export "y.png", replace\n';
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.replacements.length, 1);
});

check("name() with local macro allowed", () => {
  const src = 'graph export "x.png", name(g`i\') replace\n';
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, true);
});

check("svg export noop", () => {
  const src = fs.readFileSync(path.join(fixtures, "svg_export_noop.do"), "utf8");
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, false);
});

check("no graph noop", () => {
  const src = fs.readFileSync(path.join(fixtures, "no_graph.do"), "utf8");
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, false);
});

check("original source SHA invariant", () => {
  const src = fs.readFileSync(path.join(fixtures, "simple_png_export.do"), "utf8");
  const crypto = require("crypto");
  const before = crypto.createHash("sha256").update(src).digest("hex");
  transformDoSource(src, { platform: "darwin" });
  const after = crypto.createHash("sha256").update(src).digest("hex");
  assert.strictEqual(before, after);
});

check("helper script exists and executable path packaged", () => {
  const h = defaultHelperScript();
  assert.ok(fs.existsSync(h), h);
  const helperText = fs.readFileSync(h, "utf8");
  assert.ok(helperText.includes("codex patch rc.7.10.19"));
  assert.ok(!helperText.includes('echo "PNG_COMPAT_OK'));
  assert.ok(fs.existsSync(path.join(__dirname, "png_opaque_rgb.rb")));
  if (process.platform === "darwin") {
    const syntax = require("child_process").spawnSync(
      "/usr/bin/ruby",
      ["-c", path.join(__dirname, "png_opaque_rgb.rb")],
      { encoding: "utf8" }
    );
    assert.strictEqual(syntax.status, 0, syntax.stderr || syntax.stdout);
  }
});

check("validatePngBuffer signature", () => {
  const bad = validatePngBuffer(Buffer.from("notpng"));
  assert.strictEqual(bad.ok, false);
  const hdr = Buffer.alloc(24);
  PNG_SIGNATURE.copy(hdr);
  hdr.writeUInt32BE(800, 16);
  hdr.writeUInt32BE(600, 20);
  const ok = validatePngBuffer(hdr, 800);
  assert.strictEqual(ok.ok, true);
});

check("sips helper convert smoke produces putdocx-safe RGB PNG", () => {
  if (process.platform !== "darwin") return;
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "pngcompat-"));
  const svg = path.join(dir, "t.svg");
  const out = path.join(dir, "t.png");
  fs.writeFileSync(
    svg,
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><rect width="100" height="80" fill="#09c"/></svg>'
  );
  const r = convertSvgToRaster(svg, out, "png", 200);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(fs.existsSync(out));
  const before = fs.readFileSync(out);
  const refused = convertSvgToRaster(svg, out, "png", 300);
  assert.equal(refused.ok, false);
  assert.match(refused.stderr, /target_exists/);
  assert.deepEqual(fs.readFileSync(out), before);
  const v = validatePngBuffer(fs.readFileSync(out), 200);
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.strictEqual(fs.readFileSync(out)[25], 2, "PNG must use RGB color type 2");
});

// 按 raster 预筛逐个 .do 分类；目录缺失、没有 .do、没有 raster 导出时返回 skip 原因。
function scanRasterCorpus(dir) {
  if (!fs.existsSync(dir)) return { skip: "dir missing" };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".do")).sort();
  if (!files.length) return { skip: "no .do files" };
  let raster = 0,
    transformed = 0,
    unsupported = 0,
    noop = 0;
  const reasons = {};
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    if (!/\bgraph\s+export\b/i.test(src)) continue;
    if (!/\.(png|jpg|jpeg)\b/i.test(src) && !/\bas\s*\(\s*(png|jpg|jpeg)\s*\)/i.test(src)) continue;
    raster++;
    const r = transformDoSource(src, { platform: "darwin" });
    if (!r.ok) {
      unsupported++;
      reasons[r.reason || r.error] = (reasons[r.reason || r.error] || 0) + 1;
    } else if (r.transformed) transformed++;
    else noop++;
  }
  if (!raster) return { skip: "no raster graph export in " + files.length + " .do files" };
  return { files: files.length, raster, transformed, unsupported, noop, reasons };
}

check("synthetic realbatch corpus: exact classification", () => {
  const c = scanRasterCorpus(path.join(fixtures, "realbatch-synthetic"));
  console.log("  synthetic corpus", JSON.stringify(c));
  assert.deepStrictEqual(c, {
    files: 5,
    raster: 4,
    transformed: 2,
    unsupported: 1,
    noop: 1,
    reasons: { delimit_semicolon_with_darwin_compat_command: 1 },
  });
});

check("realbatch raster corpus: no unsupported poison", () => {
  // 本机真实语料，只在作者的 Mac 上有，也可能是空目录；CI 上靠上面的合成语料真跑。
  const c = scanRasterCorpus(path.join(__dirname, "..", "..", "..", "示例工作区", "7_temp", "realbatch", "tmpdo"));
  if (c.skip) {
    console.log("SKIP corpus (" + c.skip + ")");
    return;
  }
  console.log("  corpus", JSON.stringify(c));
  assert.strictEqual(c.unsupported, 0, "unsupported should be 0: " + JSON.stringify(c.reasons));
  assert.ok(c.transformed >= 1, "expected some transformed");
});

check("hasRasterGraphExport helper", () => {
  assert.strictEqual(hasRasterGraphExport('display "hi"\n'), false);
  assert.strictEqual(hasRasterGraphExport('graph export "a.png", replace\n'), true);
});


check("single-quoted local path rewrites", () => {
  const src = "graph export '`f'.png', replace\n";
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, true);
  assert.ok(/\.__wb_[a-f0-9]{8}\.svg/.test(r.code));
});

check("residual fail-closed for unparsed-looking raster is empty on svg-only", () => {
  const src = 'graph export "a.svg", replace\n';
  const r = transformDoSource(src, { platform: "darwin" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.transformed, false);
  assert.strictEqual((r.residuals || []).length, 0);
});

check("findResidualRasterExports statement-level not shell png", () => {
  const { findResidualRasterExports } = require("./png_compat_transform");
  const src =
    'graph export "a.svg", replace\n' +
    'shell sips -s format png in.svg --out out.png\n';
  const r = findResidualRasterExports(src);
  assert.strictEqual(r.length, 0, JSON.stringify(r));
});

if (failed) {
  console.error("\n" + failed + " failure(s)");
  process.exit(1);
}
console.log("\nALL_UNIT_PASS");
