#!/usr/bin/env node
"use strict";
// Verify the real VSIX runtime entry without loading VS Code or starting Stata.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cp = require("node:child_process");
const yauzl = require("yauzl");
const root = path.resolve(__dirname, "..");
const pkg = require(path.join(root, "package.json"));
const vsix = process.argv[2] || path.join(root, `${pkg.name}-${pkg.version}.vsix`);
assert.ok(path.isAbsolute(vsix), "Pass one absolute VSIX path");
async function extractRuntime(destination) {
  await new Promise((resolve, reject) => {
    yauzl.open(vsix, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      zip.on("error", reject);
      zip.on("entry", entry => {
        const name = entry.fileName;
        if ((!name.startsWith("extension/scripts/") && name !== "extension/dist/extension.js") || name.endsWith("/")) return zip.readEntry();
        assert.ok(!name.includes("\\") && !name.split("/").includes(".."), "Invalid member path");
        const output = path.join(destination, name);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        zip.openReadStream(entry, (err, stream) => {
          if (err) return reject(err);
          const chunks = [];
          stream.on("error", reject);
          stream.on("data", chunk => chunks.push(chunk));
          stream.on("end", () => { fs.writeFileSync(output, Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.on("end", resolve);
      zip.readEntry();
    });
  });
}
(async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "stata-vsix-runtime-"));
  try {
    await extractRuntime(temporary);
    const nativeEntry = path.join(temporary, "extension/scripts/native_close_evidence.js");
    assert.deepEqual(fs.readFileSync(nativeEntry), fs.readFileSync(path.join(root, "scripts/native_close_evidence.js")),
      "Packaged native admission helper must match the reviewed source bytes");
    const bundle = fs.readFileSync(path.join(temporary, "extension/dist/extension.js"), "utf8");
    const { DEACTIVATE } = require("./apply_backend_shutdown_patch");
    const start = bundle.indexOf("async function bHg(){");
    const end = bundle.indexOf("function HF(g){", start);
    assert.ok(start >= 0 && end > start && bundle.indexOf("async function bHg(){", start + 1) < 0,
      "Unique actual packaged deactivation entrypoint");
    assert.equal(bundle.slice(start, end), DEACTIVATE, "Packaged native deactivation must use the current helper");
    const nativeProbe = "const p=require(" + JSON.stringify(nativeEntry) +
      ");if(typeof p.capture!=='function'||p.FILE!=='native-deactivate-admission.json')throw Error('native admission entry missing');process.stdout.write('NATIVE_REQUIRE_OK');";
    const probeOptions = { cwd: temporary, encoding: "utf8", stdio: "pipe", env: { ...process.env, NODE_PATH: "" } };
    assert.equal(cp.execFileSync(process.execPath, ["-e", nativeProbe], probeOptions), "NATIVE_REQUIRE_OK");
    const environmentEntry = path.join(temporary, "extension/scripts/private_environment_core.js");
    assert.deepEqual(fs.readFileSync(environmentEntry), fs.readFileSync(path.join(root, "scripts/private_environment_core.js")),
      "Packaged private environment helper must match the reviewed source bytes");
    const environmentInit = 'require("../scripts/private_environment_core").snapshotEnvironment(process.env)';
    assert.equal(bundle.split('MO=' + environmentInit + ',GO=').length, 2,
      "Unique actual packaged default environment initialization");
    const environmentProbe = "const assert=require('node:assert/strict'),vm=require('node:vm');"
      + "const loader=require('node:module').createRequire(" + JSON.stringify(path.join(temporary, "extension/dist/extension.js")) + ");"
      + "const host={PATH:'/fixture',MCP_STATA_NO_RELOAD_ON_CLEAR:'1'};"
      + "const isolated=vm.runInNewContext(" + JSON.stringify(environmentInit) + ",{require:loader,process:{env:host}});"
      + "assert.notEqual(isolated,host);assert.equal(isolated.PATH,'/fixture');"
      + "delete isolated.MCP_STATA_NO_RELOAD_ON_CLEAR;assert.equal(host.MCP_STATA_NO_RELOAD_ON_CLEAR,'1');"
      + "process.stdout.write('PRIVATE_ENV_REQUIRE_OK');";
    assert.equal(cp.execFileSync(process.execPath, ["-e", environmentProbe], probeOptions), "PRIVATE_ENV_REQUIRE_OK");
    const coldEntry = path.join(temporary, "extension/scripts/cold_cancel_core.js");
    assert.deepEqual(fs.readFileSync(coldEntry), fs.readFileSync(path.join(root, "scripts/cold_cancel_core.js")),
      "Packaged cold Cancel helper must match the reviewed source bytes");
    const coldCall = 'require("../scripts/cold_cancel_core").coldNoop(zg,globalThis,__reason)';
    assert.equal(bundle.split(coldCall).length, 2, "Actual packaged Stop calls the cold Cancel helper once");
    const coldProbe = "const assert=require('node:assert/strict'),vm=require('node:vm');"
      + "const loader=require('node:module').createRequire(" + JSON.stringify(path.join(temporary, "extension/dist/extension.js")) + ");"
      + "assert.equal(vm.runInNewContext(" + JSON.stringify(coldCall)
      + ",{require:loader,zg:{},__reason:'package boundary'}),null);process.stdout.write('COLD_CANCEL_REQUIRE_OK');";
    assert.equal(cp.execFileSync(process.execPath, ["-e", coldProbe], probeOptions), "COLD_CANCEL_REQUIRE_OK");
    const shellEntry = path.join(temporary, "extension/scripts/stata_probe_shell_core.js");
    assert.deepEqual(fs.readFileSync(shellEntry), fs.readFileSync(path.join(root, "scripts/stata_probe_shell_core.js")),
      "Packaged probe shell must match the reviewed source bytes");
    const shellCall = 'require("../scripts/stata_probe_shell_core").probeShell(exportCode)';
    assert.equal(bundle.split(shellCall).length, 2, "Actual packaged graph export calls the probe shell once");
    assert.equal(bundle.split('const probeCode = require("../scripts/stata_probe_shell_core").rcTransparent([').length, 2,
      "Actual packaged graph inventory calls the probe shell once");
    // The bundle's call and the Stop checkpoint module (extension-root require) both resolve the packaged shell.
    const shellProbe = "const assert=require('node:assert/strict'),vm=require('node:vm');"
      + "const loader=require('node:module').createRequire(" + JSON.stringify(path.join(temporary, "extension/dist/extension.js")) + ");"
      + "assert.match(vm.runInNewContext(" + JSON.stringify(shellCall) + ",{require:loader,exportCode:'display 1'}),/^nobreak \\{[\\s\\S]*\\nlocal __wb_probe_rc0\\n$/);"
      + "require(" + JSON.stringify(path.join(temporary, "extension/scripts/stop_checkpoint_core.js")) + ");"
      + "process.stdout.write('PROBE_SHELL_REQUIRE_OK');";
    assert.equal(cp.execFileSync(process.execPath, ["-e", shellProbe], probeOptions), "PROBE_SHELL_REQUIRE_OK");
    const deltaEntry = path.join(temporary, "extension/scripts/graph_delta_core.js");
    assert.deepEqual(fs.readFileSync(deltaEntry), fs.readFileSync(path.join(root, "scripts/graph_delta_core.js")),
      "Packaged graph delta helper must match the reviewed source bytes");
    const deltaCall = 'require("../scripts/graph_delta_core").parseInventory(text)';
    assert.equal(bundle.split("return " + deltaCall + ";").length, 2, "Actual packaged graph inventory parses through the helper once");
    for (const call of ['require("../scripts/graph_delta_core").clockLine("__codex_gi_fh")',
      'require("../scripts/graph_delta_core").changedGraphs(baseline, postInventory, __codexPreparedGraphRuns.get(runId))',
      'require("../scripts/graph_delta_core").exportLines(changed.map(']) {
      assert.equal(bundle.split(call).length, 2, "Actual packaged graph delta call appears once: " + call);
    }
    const deltaProbe = "const assert=require('node:assert/strict'),vm=require('node:vm');"
      + "const loader=require('node:module').createRequire(" + JSON.stringify(path.join(temporary, "extension/dist/extension.js")) + ");"
      + "const parsed=vm.runInNewContext(" + JSON.stringify(deltaCall) + ",{require:loader,text:'1\\tGraph\\ts \\n#clock\\ts\\n'});"
      + "assert.equal(parsed.length,1);assert.equal(parsed.stataClock,'s');process.stdout.write('GRAPH_DELTA_REQUIRE_OK');";
    assert.equal(cp.execFileSync(process.execPath, ["-e", deltaProbe], probeOptions), "GRAPH_DELTA_REQUIRE_OK");
    const entry = path.join(temporary, "extension/scripts/mcp_stata_runtime_patch.js");
    const probe = "const p=require(" + JSON.stringify(entry) +
      ");if(typeof p.patchRuntime!=='function')throw Error('runtime entry missing');process.stdout.write('RUNTIME_REQUIRE_OK');";
    assert.equal(cp.execFileSync(process.execPath, ["-e", probe], {
      cwd: temporary, encoding: "utf8", stdio: "pipe", env: { ...process.env, NODE_PATH: "" },
    }), "RUNTIME_REQUIRE_OK");
    // Negative control: missing runtime data must make the exact entry fail.
    fs.unlinkSync(path.join(temporary, "extension/scripts/runtime/stata_bulk_cache.original.json"));
    assert.throws(() => cp.execFileSync(process.execPath, ["-e", probe], {
      cwd: temporary, encoding: "utf8", stdio: "pipe", env: { ...process.env, NODE_PATH: "" },
    }), error => /MODULE_NOT_FOUND/.test(String(error.stderr)));
    fs.unlinkSync(nativeEntry);
    assert.throws(() => cp.execFileSync(process.execPath, ["-e", nativeProbe], probeOptions),
      error => /MODULE_NOT_FOUND/.test(String(error.stderr)));
    fs.unlinkSync(environmentEntry);
    assert.throws(() => cp.execFileSync(process.execPath, ["-e", environmentProbe], probeOptions),
      error => /MODULE_NOT_FOUND/.test(String(error.stderr)));
    fs.unlinkSync(coldEntry);
    assert.throws(() => cp.execFileSync(process.execPath, ["-e", coldProbe], probeOptions),
      error => /MODULE_NOT_FOUND/.test(String(error.stderr)));
    fs.unlinkSync(shellEntry);
    assert.throws(() => cp.execFileSync(process.execPath, ["-e", shellProbe], probeOptions),
      error => /MODULE_NOT_FOUND/.test(String(error.stderr)));
    fs.unlinkSync(deltaEntry);
    assert.throws(() => cp.execFileSync(process.execPath, ["-e", deltaProbe], probeOptions),
      error => /MODULE_NOT_FOUND/.test(String(error.stderr)));
    // Resolve each helper from the extracted bundle. A fresh process for each
    // negative control prevents require.cache from masking a missing member.
    const loader = "const load = require('node:module').createRequire(" +
      JSON.stringify(path.join(temporary, "extension/dist/extension.js")) + ");";
    const helpers = {
      optional_graph_capture: "assert.equal(typeof mod.prepare,'function');assert.equal(typeof mod.materialize,'function');",
      disk_admission_core: "const d = mod.decide({samples:[20000000000],peak:0,route:'agent'});assert.equal(d.status,'REFUSED_NOT_DISPATCHED');",
      visible_log_projection: "assert.equal(typeof mod.displayMessage,'function');assert.equal(typeof mod.displayPage,'function');",
      terminal_setup_prompt: "assert.equal(typeof mod.setupPrompt,'function');",
    };
    const ado = 'scripts/__wb_gsnap.ado.in';
    assert.deepEqual(fs.readFileSync(path.join(temporary, 'extension', ado)), fs.readFileSync(path.join(root, ado)));
    for (const [name, check] of Object.entries(helpers)) {
      const rel = '../scripts/' + name;
      const file = path.join(temporary, 'extension/scripts', name + '.js');
      assert.ok(bundle.includes(JSON.stringify(rel)) || bundle.includes("'" + rel + "'"), 'Bundle must reference ' + rel);
      assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(root, 'scripts', name + '.js')));
      const code = loader + "const assert=require('node:assert/strict');const mod=load(" + JSON.stringify(rel) + ");" + check;
      cp.execFileSync(process.execPath, ['-e', code], probeOptions);
      fs.unlinkSync(file);
      assert.throws(() => cp.execFileSync(process.execPath, ['-e', code], probeOptions),
        error => /MODULE_NOT_FOUND/.test(String(error.stderr)) && String(error.stderr).includes(rel));
    }
    console.log(JSON.stringify({ verdict: "PASS", actualVsix: vsix,
      verifiedHelpers: Object.keys(helpers), missingHelperControls: true,
      actualRuntimeRequire: true, missingResourceNegativeControl: true,
      nativeAdmissionModuleRequire: true, nativeDeactivationFragment: true,
      missingNativeModuleNegativeControl: true, privateEnvironmentModuleRequire: true,
      actualPrivateEnvironmentInitialization: true, missingPrivateEnvironmentNegativeControl: true,
      actualColdCancelRequire: true, missingColdCancelNegativeControl: true,
      actualProbeShellRequire: true, missingProbeShellNegativeControl: true,
      actualGraphDeltaRequire: true, missingGraphDeltaNegativeControl: true, nativeVerified: false }));
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
