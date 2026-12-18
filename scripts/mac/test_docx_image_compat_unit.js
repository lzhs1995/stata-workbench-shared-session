#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  transformDoSource,
  defaultDocxHelperScript,
} = require("./png_compat_transform");
const python = process.env.PYTHON || "/usr/bin/python3";

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${name}: ${error.stack || error}`);
  }
}

check("putdocx and p_tdocx images use markers and post-save injection", () => {
  const source = [
    "putdocx begin",
    "forvalues i = 1/2 {",
    '    p_tdocx image "${figdir}/d_`i\'.png", width(4in) height(3in)',
    "}",
    'p_tdocx save "${docdir}/report.docx", replace',
  ].join("\n");
  const result = transformDoSource(source, { platform: "darwin" });
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.transformed, true);
  assert.strictEqual(result.replacements.filter((item) => item.kind === "document-image").length, 1);
  assert.strictEqual(result.replacements.filter((item) => item.kind === "document-save").length, 1);
  assert.match(result.code, /__CODEX_DOCX_IMAGE_V1__\|cwd=`__wb_dc_[0-9a-f]{8}'\|stage=`__wb_ds_[0-9a-f]{8}'\|path=/);
  assert.ok(result.code.includes("|path=${figdir}/d_`i'.png"));
  assert.ok(result.code.includes("width=4in|height=3in"));
  assert.ok(result.code.includes("docx_image_inject.py"));
  assert.ok(!/^\s*p_tdocx\s+image\b/im.test(result.code));
});

check("DOCX transform is idempotent", () => {
  const source = [
    'putdocx image "/tmp/a.png", width(4)',
    'putdocx save "/tmp/a.docx", replace',
  ].join("\n");
  const first = transformDoSource(source, { platform: "darwin" });
  const second = transformDoSource(first.code, { platform: "darwin" });
  assert.strictEqual(first.ok, true);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.code, first.code);
  assert.strictEqual(second.transformed, false);
});

check("SVG document images convert to a temporary PNG before marker insertion", () => {
  const source = [
    'putdocx image "${figdir}/chart.svg", width(4)',
    'putdocx save "${docdir}/chart.docx", replace',
  ].join("\n");
  const result = transformDoSource(source, { platform: "darwin" });
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.ok(!result.code.includes("chart.__docxcompat__.png"));
  assert.ok(result.code.includes('--stage --src "${figdir}/chart.svg"'));
  assert.ok(result.code.includes("png_compat_sips.sh"));
  assert.ok(!/^\s*putdocx\s+image\b/im.test(result.code));
});

check("non-Darwin document commands remain byte-identical", () => {
  const source = 'putdocx image "/tmp/a.png"\nputdocx save "/tmp/a.docx", replace\n';
  const result = transformDoSource(source, { platform: "win32" });
  assert.strictEqual(result.code, source);
  assert.strictEqual(result.transformed, false);
});

check("DOCX helper exists and compiles", () => {
  const helper = defaultDocxHelperScript();
  assert.ok(fs.existsSync(helper), helper);
  if (process.platform !== "darwin") return;
  const result = spawnSync(python, ["-B", "-c",
    "import pathlib, sys; compile(pathlib.Path(sys.argv[1]).read_bytes(), sys.argv[1], 'exec')", helper],
  { encoding: "utf8" });
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const other = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8zwACTGCSAQANHQEDgslx/wAAAABJRU5ErkJggg==", "base64");
function isolated(fn) {
  return () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "docx-image-compat-"));
    try { fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  };
}

check("image-time snapshots survive cd, failed saves and repeated PNG/SVG loop iterations", isolated(root => {
  if (process.platform !== "darwin") return;
  const file = name => path.join(root, name);
  const read = name => fs.readFileSync(file(name));
  const write = (name, bytes) => fs.writeFileSync(file(name), bytes);
  const helper = defaultDocxHelperScript();
  const code = src => {
    const result = transformDoSource(src, { platform: "darwin" });
    assert.ok(result.ok, JSON.stringify(result));
    assert.doesNotMatch(result.code, /runiform\s*\(|set\s+(?:seed|rngstate)/i);
    return result.code;
  };
  const run = (args, cwd = root, success = true) => {
    const r = spawnSync(python, ["-B", ...args], { cwd, timeout: 30000, env: { ...process.env, TMPDIR: root } });
    assert.ifError(r.error);
    assert.strictEqual(r.status, success ? 0 : 69, r.stderr.toString());
  };
  const stages = () => fs.readdirSync(root).filter(s => s.startsWith("wb-docx-stage-"));
  const tag = c => c.match(/putdocx text \("([^"\n]+)"\)/)[1];
  function stage(c, name, success = true) {
    assert.ok(c.includes(`--stage --src "${name}"`), c);
    assert.ok(c.indexOf("confirm file ") < c.indexOf(" --stage ") && c.indexOf(" --stage ") < c.indexOf("putdocx text"));
    const args = [helper, "--stage", "--src", name, "--receipt", "pointer"];
    if (name.endsWith(".svg")) args.push("--sips", c.match(/--sips "([^"]+)"/)[1]);
    run(args, root, success);
    if (!success) return assert.ok(!fs.existsSync(file("pointer")));
    const id = read("pointer").toString().trim();
    fs.unlinkSync(file("pointer"));
    assert.match(id, /^[0-9a-f]{24}$/);
    const marker = tag(c).replace(/`__wb_dc_\w+'/, root).replace(/`__wb_ds_\w+'/, id);
    assert.ok(marker.includes(`|cwd=${root}|stage=${id}|path=${name}|`));
    return { marker, bytes: read(`wb-docx-stage-${id}/image.png`) };
  }
  function save(name, items) {
    // Supply only the native OOXML shell and run the real injection entry point.
    const out = "../results/" + name + ".docx";
    run(["-c", [
      "import sys, zipfile, xml.sax.saxutils as xml",
      "with zipfile.ZipFile(sys.argv[1], 'x') as z:",
      "    body = ''.join('<w:p><w:r><w:t>'+xml.escape(t)+'</w:t></w:r></w:p>' for t in sys.argv[2:])",
      '    z.writestr("word/document.xml", \'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>\'+body+\'</w:body></w:document>\')',
      '    z.writestr("[Content_Types].xml", \'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>\')',
      '    z.writestr("word/_rels/document.xml.rels", \'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>\')',
    ].join("\n"), out, ...items.map(i => i.marker)], file("other"));
    run([helper, "--docx", out], file("other"));
    items.forEach(({ bytes }, i) => {
      const r = spawnSync("/usr/bin/unzip", ["-p", file("results/"+name+".docx"), `word/media/imageCodex${i+1}.png`]);
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(r.stdout, bytes);
    });
    assert.deepStrictEqual(stages(), []);
  }
  for (const d of ["other", "results"]) fs.mkdirSync(file(d));
  const special = "a  b.__docxcompat__.png", sibling = "a b.__docxcompat__.png";
  write(special, png); write(sibling, other); write("a  b.png", png);
  for (const d of ["other", "results"]) write(d+"/a  b.png", other);
  write("existing.docx", "keepme");
  const intact = () => {
    assert.deepStrictEqual(read(special), png);
    assert.deepStrictEqual(read(sibling), other);
    assert.strictEqual(read("existing.docx").toString(), "keepme");
  };
  for (const verb of ["putdocx", "p_tdocx"]) {
    const miss = code(`capture ${verb} image "missing.png"`);
    assert.match(miss, /capture confirm file "missing.png"/);
    stage(miss, "missing.png", false);
    const item = stage(code(`${verb} image "a  b.png"`), "a  b.png");
    assert.deepStrictEqual(item.bytes, png);
    write("a  b.png", other);
    save(verb, [item]);
    write("a  b.png", png);
  }
  const svg = color => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect width="64" height="32" fill="${color}"/></svg>`;
  write("a  b.svg", svg("red"));
  for (const name of [special, "a  b.svg"]) {
    const c = code(`putdocx image "${name}"\ncapture putdocx save "existing.docx"`);
    const item = stage(c, name);
    assert.match(c, /capture confirm new file "existing.docx"/);
    // A refused save leaves its pending snapshot available to a new save.
    assert.throws(() => fs.writeFileSync(file("existing.docx"), "", { flag: "wx" }), /EEXIST/);
    intact();
    save(name, [item]);
    intact();
  }
  write("a  b.svg", "invalid SVG");
  stage(code('capture putdocx image "a  b.svg"'), "a  b.svg", false);
  assert.deepStrictEqual(stages(), []);
  intact();
  for (const ext of ["png", "svg"]) {
    const c = code("forvalues i = 1/2 {\n p_tdocx image \"d_`i'."+ext+"\"\n}");
    const pair = ext === "png" ? [png, other] : [svg("red"), svg("blue")];
    const items = pair.map((data, i) => {
      const name = `d_${i+1}.${ext}`;
      write(name, data);
      return stage(c.replaceAll("`i'", String(i+1)), name);
    });
    assert.strictEqual(stages().length, 2);
    assert.notDeepStrictEqual(items[0].bytes, items[1].bytes);
    save("loop-"+ext, items);
  }
}));

check("DOCX helper injects images and preserves package namespaces across calls", isolated(root => {
  if (process.platform !== "darwin") return;
  const word = path.join(root, "word");
  fs.mkdirSync(path.join(root, "_rels"), { recursive: true });
  fs.mkdirSync(path.join(word, "_rels"), { recursive: true });
  const imagePath = path.join(root, "figure.png");
  fs.writeFileSync(imagePath, png);
  const marker =
    `__CODEX_DOCX_IMAGE_V1__|path=${imagePath}|width=4in|height=3in` +
    `|__END_CODEX_DOCX_IMAGE_V1__`;
  fs.writeFileSync(
    path.join(root, "[Content_Types].xml"),
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  fs.writeFileSync(
    path.join(root, "_rels", ".rels"),
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  fs.writeFileSync(
    path.join(word, "document.xml"),
    `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>${marker}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`
  );
  fs.writeFileSync(
    path.join(word, "_rels", "document.xml.rels"),
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  );
  const docx = path.join(root, "fixture.docx");
  const zipped = spawnSync(
    "/usr/bin/zip",
    ["-q", "-r", docx, "[Content_Types].xml", "_rels", "word"],
    { cwd: root, encoding: "utf8" }
  );
  assert.strictEqual(zipped.status, 0, zipped.stderr || zipped.stdout);
  const batch = [path.join(root, "batch1.docx"), path.join(root, "batch2.docx")];
  for (const file of batch) fs.copyFileSync(docx, file);
  const injected = spawnSync(python, ["-B", defaultDocxHelperScript(), "--docx", docx], {
    encoding: "utf8",
  });
  assert.strictEqual(injected.status, 0, injected.stderr || injected.stdout);
  assert.strictEqual(injected.stdout, "",
    "successful DOCX injection must stay silent so repeated Stata shell calls cannot fill a pipe");
  const markerPath = docx + ".__docxcompat_ok";
  assert.ok(fs.existsSync(markerPath));
  const result = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  assert.strictEqual(result.injected, 1);
  // One interpreter exercises ElementTree's shared namespace registry. A
  // content-types fix must not prefix relationships on the next document.
  const repeated = spawnSync(python, ["-B", "-c", [
    "import pathlib, runpy, sys",
    "inject = runpy.run_path(sys.argv[1])['inject']",
    "for name in sys.argv[2:]:",
    "    file = pathlib.Path(name)",
    "    assert inject(file)['injected'] == 1",
    "    before = file.read_bytes()",
    "    assert inject(file)['unchanged'] is True",
    "    assert file.read_bytes() == before",
  ].join("\n"), defaultDocxHelperScript(), ...batch], { encoding: "utf8" });
  assert.strictEqual(repeated.status, 0, repeated.stderr || repeated.stdout);
  for (const file of [docx, ...batch]) {
    const documentXml = spawnSync("/usr/bin/unzip", ["-p", file, "word/document.xml"], {
      encoding: "utf8",
    }).stdout;
    const rels = spawnSync("/usr/bin/unzip", ["-p", file, "word/_rels/document.xml.rels"], {
      encoding: "utf8",
    }).stdout;
    // unzip treats brackets as a glob; use Python's exact ZIP member lookup.
    const exactTypes = spawnSync(python, ["-B", "-c",
      "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read('[Content_Types].xml'))",
      file], { encoding: "utf8" });
    assert.strictEqual(exactTypes.status, 0, exactTypes.stderr);
    assert.match(exactTypes.stdout, /<Types xmlns="http:\/\/schemas.openxmlformats.org\/package\/2006\/content-types"/);
    assert.match(rels, /<Relationships xmlns="http:\/\/schemas.openxmlformats.org\/package\/2006\/relationships"/);
    const entries = spawnSync("/usr/bin/unzip", ["-Z1", file], { encoding: "utf8" }).stdout;
    assert.ok(documentXml.includes("wp:extent"), documentXml);
    assert.ok(documentXml.includes('cx="3657600"'));
    assert.ok(documentXml.includes('cy="2743200"'));
    assert.ok(!documentXml.includes("__CODEX_DOCX_IMAGE_V1__"));
    assert.ok(rels.includes("relationships/image"));
    assert.ok(entries.includes("word/media/imageCodex1.png"), entries);
    const embedded = spawnSync("/usr/bin/unzip", ["-p", file, "word/media/imageCodex1.png"]).stdout;
    assert.deepStrictEqual(embedded, fs.readFileSync(imagePath));
    const packageRels = spawnSync("/usr/bin/unzip", ["-p", file, "_rels/.rels"]).stdout;
    assert.deepStrictEqual(packageRels, fs.readFileSync(path.join(root, "_rels", ".rels")));
  }
  assert.ok(fs.existsSync(markerPath));
}));

check("DOCX preserves QName namespace values and nested scope", isolated(root => {
  fs.writeFileSync(path.join(root, "figure.png"), png);
  const result = spawnSync(python, ["-B", path.join(__dirname, "test_docx_namespace_unit.py")], {
    cwd: root, encoding: "utf8",
  });
  assert.strictEqual(result.status, 0, result.stderr || result.stdout);
}));

if (failures) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nDOCX_IMAGE_COMPAT_UNIT_PASS");
