'use strict';

/**
 * Statische Pruefung des NSIS-Deinstaller-Skripts (NSIS laeuft nicht unter
 * Linux/CI). Stellt sicher, dass beim Deinstallieren die Kill-Switch-Regeln
 * entfernt und die Outbound-Policy wiederhergestellt wird.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const NSH_PATH = path.join(ROOT, 'scripts/installer.nsh');
const nsh = fs.readFileSync(NSH_PATH, 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// Kommentare entfernen, damit nur ausfuehrbarer Code geprueft wird.
const code = nsh.split('\n').filter(l => !/^\s*;/.test(l)).join('\n');

// Edition dieser App (Kill-Switch-Regelpraefix, siehe core editions.js)
const EDITION = 'community';
const OWN_PREFIX = 'GateControl_Community_KS';
const OTHER_PREFIX = 'GateControl_Pro_KS';
const LEGACY_PREFIX = 'GateControl_KS';
// RDP-Freigaberegel (core rdp-allow.js / editions.rdpAllowRuleName)
const OWN_RDP_RULE = 'GateControl_Community_RDP_Allow_In_3389';
const OTHER_RDP_RULE = 'GateControl_Pro_RDP_Allow_In_3389';
const LEGACY_RDP_RULE = 'GateControl_RDP_Allow_In_3389';
const MAIN_JS = 'src/main/main.js';
// the edition is said once, for everything behind src/system (the core refuses to go on without it)
const SYSTEM_RE = /system = createSystem\(\{\s*log,\s*edition: 'community',/;

// !define NAME "WERT" aus dem Skript
const defines = Object.fromEntries([...code.matchAll(/^!define (\w+) "([^"]*)"/gm)].map(m => [m[1], m[2]]));
// ${NAME} durch den Define-Wert ersetzen (wie makensis beim Kompilieren)
const resolveDefines = (s) => s.replace(/\$\{(GC_[A-Z_]+)\}/g, (m, n) => (n in defines ? defines[n] : m));

// Alle PowerShell-Befehle des Kill-Switch-Aufraeumens (Defines aufgeloest)
function psCommands() {
  const body = macroBody('GC_CLEANUP_KILLSWITCH_FIREWALL');
  const cmds = [...body.matchAll(/-Command "([^"]*)"/g)].map(m => resolveDefines(m[1]));
  assert.ok(cmds.length > 0, 'kein PowerShell-Befehl gefunden');
  return cmds;
}

function coreModule(rel) {
  const candidates = [];
  try { candidates.push(require.resolve('@gatecontrol/client-core/' + rel)); } catch { /* nicht installiert */ }
  candidates.push(path.join(ROOT, '..', 'gatecontrol-client-core', rel));
  return candidates.find(c => fs.existsSync(c)) || null;
}

function macroBody(name) {
  const m = code.match(new RegExp('!macro ' + name + '\\b[^\\n]*\\n([\\s\\S]*?)!macroend'));
  assert.ok(m, 'Makro ' + name + ' fehlt');
  return m[1];
}

function coreKillswitchSource() {
  const file = coreModule('src/system/killswitch.js');
  return file ? fs.readFileSync(file, 'utf8') : null;
}

// Dateiname der App-Exe, wie electron-builder ihn bildet
// (appInfo.productFilename: win.executableName ?? executableName ?? productName).
function expectedExeFilename() {
  const b = pkg.build || {};
  const name = (b.win && b.win.executableName) || b.executableName || b.productName || pkg.productName || pkg.name;
  return name + '.exe';
}

// Alle Verweise auf eine Exe im Installationsverzeichnis ($INSTDIR\...exe).
function instdirExeRefs() {
  return [...code.matchAll(/\$INSTDIR\\([^"'\r\n]*?\.exe)/gi)].map(m => m[1]);
}

describe('NSIS installer script (scripts/installer.nsh)', () => {
  it('leaves out the last page only after an update, and only when the app was started', () => {
    const pre = code.slice(code.indexOf('Function GcFinishPre'));
    const body = pre.slice(0, pre.indexOf('FunctionEnd')).replace(/\s+/g, ' ');
    assert.match(body, /\$\{If\} \$\{isUpdated\} Call StartApp Call GcAppRuns \$\{If\} \$0 == 1 Abort \$\{EndIf\} \$\{EndIf\}/);
    assert.equal(code.match(/\bAbort\b/g).length, 1);
    assert.match(code, /\$\{StdUtils\.ExecShellAsUser\} \$0 "\$launchLink" "open" "\$1"/);
  });

  it('is wired into electron-builder via nsis.include', () => {
    assert.equal(pkg.build.nsis.include, 'scripts/installer.nsh');
  });

  it('is plain ASCII (makensis reads files without BOM as ANSI)', () => {
    assert.ok(!/[^\x00-\x7F]/.test(nsh), 'Nicht-ASCII-Zeichen im Skript');
  });

  it('customUnInstall runs the kill-switch cleanup, but not on updates', () => {
    const body = macroBody('customUnInstall');
    assert.match(body, /\$\{IfNot\} \$\{isUpdated\}\s+(;[^\n]*\s+)?!insertmacro GC_CLEANUP_KILLSWITCH_FIREWALL/);
  });

  it('uses this edition\'s kill-switch prefix, derived like the core does', () => {
    assert.equal(defines.GC_KS_PREFIX, OWN_PREFIX);
    const editionsFile = coreModule('src/services/editions.js');
    if (!editionsFile) return;
    const editions = require(editionsFile);
    assert.equal(editions.killSwitchRulePrefix(EDITION), OWN_PREFIX);
    assert.equal(editions.LEGACY_KILLSWITCH_RULE_PREFIX, LEGACY_PREFIX);
    // Die eigene Edition im Core passt zur package.json dieser App
    const own = editions.getEdition(EDITION);
    assert.equal(own.appId, pkg.build.appId);
    assert.equal(own.productName, pkg.build.productName);
    // Die andere Edition: GUID/productName fuer die Erkennung im Deinstaller
    const [other] = editions.otherEditions(EDITION);
    assert.equal(editions.killSwitchRulePrefix(other.id), OTHER_PREFIX);
    assert.equal(defines.GC_OTHER_EDITION_GUID, other.guid);
    assert.equal(defines.GC_OTHER_EDITION_PRODUCT, other.productName);
  });

  it('core edition GUIDs match electron-builder\'s UUID v5 of the appId', (t) => {
    const editionsFile = coreModule('src/services/editions.js');
    let UUID;
    try { ({ UUID } = require('builder-util-runtime')); } catch { /* nicht installiert */ }
    if (!editionsFile || !UUID) { t.skip('core oder builder-util-runtime nicht gefunden'); return; }
    const ns = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3');
    for (const e of Object.values(require(editionsFile).EDITIONS)) {
      assert.equal(e.guid, UUID.v5(e.appId, ns), e.id);
    }
  });

  it('main process passes its edition to the core kill switch', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    assert.match(main, SYSTEM_RE);
    assert.match(main, /killSwitch = new KillSwitchControl\(system\.killSwitch\);/);
  });

  it('only asks whether the other edition\'s kill-switch rules are there, and never touches them', () => {
    const uses = resolveDefines(code).split(OTHER_PREFIX).length - 1;
    // der Define, das Zaehlen per PowerShell, das Nachsehen per netsh - sonst nichts
    assert.equal(uses, 3);
    assert.ok(resolveDefines(code).includes(`$$other = { [IO.File]::Exists([Environment]::GetFolderPath('ProgramFiles')+'\\GateControl Pro Notausgang\\internet-freigeben.ps1') -and @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $$_.DisplayName -like '${OTHER_PREFIX}_*' }).Count -gt 0 };`));
    assert.ok(resolveDefines(code).includes(`show rule name=${OTHER_PREFIX}_Allow_Loopback\``));
    // Auch nicht per Wildcard: das Legacy-Muster passt nicht auf neue Namen
    assert.ok(!(OTHER_PREFIX + '_Allow_API').startsWith(LEGACY_PREFIX + '_'));
    assert.ok(!(OWN_PREFIX + '_Allow_API').startsWith(LEGACY_PREFIX + '_'));
    assert.ok(!resolveDefines(code).includes("-like 'GateControl_*'"));
    assert.ok(!/-like '[^']*\*[^']*_KS_/.test(resolveDefines(code)), 'Wildcard vor _KS_ wuerde fremde Praefixe treffen');
  });

  it('finds kill-switch rules by DisplayName prefix via PowerShell', () => {
    const body = macroBody('GC_CLEANUP_KILLSWITCH_FIREWALL');
    for (const ps of psCommands()) {
      assert.match(ps, new RegExp("Get-NetFirewallRule -PolicyStore PersistentStore \\| Where-Object \\{ \\$\\$_\\.DisplayName -like '" + OWN_PREFIX + "_\\*'"));
      assert.match(ps, /\$\$ks \| Remove-NetFirewallRule/);
    }
    assert.match(body, /!insertmacro GC_NETSH_DELETE_KS_RULES \$\{GC_KS_PREFIX\}/);
  });

  it('removes legacy GateControl_KS_ rules only when the other edition is absent', () => {
    const body = macroBody('GC_CLEANUP_KILLSWITCH_FIREWALL');
    // Erkennung laeuft vor dem Aufraeumen
    assert.ok(body.indexOf('!insertmacro GC_DETECT_OTHER_EDITION') >= 0);
    assert.ok(body.indexOf('!insertmacro GC_DETECT_OTHER_EDITION') < body.indexOf('-Command'));
    // PowerShell: genau ein Befehl mit Legacy-Muster, im Zweig "$6 != 1"
    const withLegacy = psCommands().filter(ps => ps.includes("'" + LEGACY_PREFIX + "_*'"));
    assert.equal(withLegacy.length, 1);
    // Der If-Zweig darf kein ${EndIf} ueberspringen (erste $6-Abfrage ist nur DetailPrint)
    const m = body.match(/\$\{If\} \$6 == 1\n((?:(?!\$\{EndIf\})[\s\S])*?)\$\{Else\}\n([\s\S]*?)\$\{EndIf\}/);
    assert.ok(m, 'Verzweigung ueber $6 fehlt');
    assert.ok(!m[1].includes(LEGACY_PREFIX + '_*'), 'Legacy-Muster im Zweig "andere Edition vorhanden"');
    assert.ok(m[2].includes("-like '" + LEGACY_PREFIX + "_*'"));
    // netsh-Fallback: Altregeln nur bei $6 == 0
    assert.match(body, /\$\{If\} \$6 == 0\s+!insertmacro GC_NETSH_DELETE_KS_RULES GateControl_KS\s+\$\{EndIf\}/);
    assert.equal([...body.matchAll(/GC_NETSH_DELETE_KS_RULES GateControl_KS\b/g)].length, 1);
  });

  it('detects the other edition via registry, install dir and running process (fail-safe)', () => {
    const det = macroBody('GC_DETECT_OTHER_EDITION');
    assert.match(det, /StrCpy \$6 0/);
    for (const root of ['HKLM', 'HKCU']) {
      assert.match(det, new RegExp('ReadRegStr \\$4 ' + root + ' "Software\\\\\\$\\{GC_OTHER_EDITION_GUID\\}" InstallLocation'));
    }
    assert.match(det, /\$\{FileExists\} "\$PROGRAMFILES64\\\$\{GC_OTHER_EDITION_PRODUCT\}\\\$\{GC_OTHER_EDITION_PRODUCT\}\.exe"/);
    assert.match(det, /tasklist\.exe" \/FI "IMAGENAME eq \$\{GC_OTHER_EDITION_PRODUCT\}\.exe"/);
    // tasklist nicht ausfuehrbar -> als vorhanden werten
    assert.match(det, /\$\{If\} \$3 != 0\s+StrCpy \$6 1/);
    // $6 wird gesichert und wiederhergestellt
    const body = macroBody('GC_CLEANUP_KILLSWITCH_FIREWALL');
    assert.match(body, /Push \$6/);
    assert.match(body, /Pop \$6/);
  });

  it('restores outbound policy only when kill-switch rules existed, keeping inbound', () => {
    for (const ps of psCommands()) {
    // Keine Regeln -> sofort beenden, bevor die Policy angefasst wird
    const early = ps.indexOf('if ($$ks.Count -eq 0) { exit 0 }');
    assert.ok(early > 0 && early < ps.indexOf('Set-NetFirewallProfile'));
    assert.match(ps, /foreach \(\$\$p in 'Domain','Private','Public'\)/);
    assert.match(ps, /DefaultOutboundAction -eq 'Block'\) \{ Set-NetFirewallProfile -PolicyStore PersistentStore -Name \$\$p -DefaultOutboundAction Allow \}/);
    // Nur Outbound setzen, Inbound nie
    assert.ok(!/DefaultInboundAction|AllowInboundRules/.test(ps));
    // Policy zuruecksetzen, bevor die Regeln geloescht werden
    assert.ok(ps.indexOf('Set-NetFirewallProfile') < ps.indexOf('Remove-NetFirewallRule'));
    }
  });

  it('leaves the policy while the kill switch of the other edition blocks as well', () => {
    assert.equal(defines.GC_OTHER_KS_PREFIX, OTHER_PREFIX);
    const guarded = psCommands().filter((ps) => ps.includes(`-like '${OTHER_PREFIX}_*'`));
    assert.equal(guarded.length, 1);
    // vor dem Loeschen der eigenen Regeln und danach noch einmal: Wer zuletzt geht, oeffnet
    assert.match(guarded[0], /if \(-not \(& \$\$other\)\) \{ & \$\$open \}; \$\$ks \| Remove-NetFirewallRule; if \(-not \(& \$\$other\)\) \{ & \$\$open \}; exit 10/);
    const body = macroBody('GC_CLEANUP_KILLSWITCH_FIREWALL');
    assert.match(body, /show rule name=\$\{GC_OTHER_KS_PREFIX\}_Allow_Loopback`\s+Pop \$3\s+\$\{If\} \$3 == 0\s+StrCpy \$2 0/);
  });

  it('uses this edition\'s RDP allow rule name, derived like the core does', () => {
    assert.equal(defines.GC_RDP_RULE, OWN_RDP_RULE);
    assert.equal(defines.GC_LEGACY_RDP_RULE, LEGACY_RDP_RULE);
    const editionsFile = coreModule('src/services/editions.js');
    if (!editionsFile) return;
    const editions = require(editionsFile);
    assert.equal(editions.rdpAllowRuleName(EDITION), OWN_RDP_RULE);
    assert.equal(editions.LEGACY_RDP_ALLOW_RULE_NAME, LEGACY_RDP_RULE);
    const [other] = editions.otherEditions(EDITION);
    assert.equal(editions.rdpAllowRuleName(other.id), OTHER_RDP_RULE);
  });

  it('main process passes its edition to the core RDP allow service', () => {
    const main = fs.readFileSync(path.join(ROOT, MAIN_JS), 'utf8');
    assert.match(main, SYSTEM_RE);
    assert.match(main, /rdpAllow = remoteDesktopControl\(system\.remoteDesktop\)\.allow;/);
    assert.match(main, /\.reconcile\(\{ wanted: /, 'RDP-Regel wird beim Start nicht abgeglichen');
  });

  it('never references the other edition\'s RDP allow rule', () => {
    const resolved = resolveDefines(nsh);
    assert.ok(!resolved.includes(OTHER_RDP_RULE), OTHER_RDP_RULE + ' im Skript');
    // Jeder RDP-Regelname im Skript ist der eigene oder die Altregel
    const names = new Set(resolved.match(/GateControl_[A-Za-z0-9_]*RDP[A-Za-z0-9_]*/g) || []);
    assert.deepEqual([...names].sort(), [LEGACY_RDP_RULE, OWN_RDP_RULE].sort());
  });

  it('customUnInstall removes this edition\'s RDP rule, but not on updates', () => {
    const body = macroBody('customUnInstall');
    const m = body.match(/\$\{IfNot\} \$\{isUpdated\}\n([\s\S]*?)\$\{EndIf\}/);
    assert.ok(m, 'isUpdated-Block fehlt');
    assert.match(m[1], /!insertmacro GC_CLEANUP_RDP_FIREWALL/);
    assert.equal([...code.matchAll(/!insertmacro GC_CLEANUP_RDP_FIREWALL\b/g)].length, 1);
    const rdp = macroBody('GC_CLEANUP_RDP_FIREWALL');
    assert.match(rdp, /nsExec::ExecToLog `"\$1" advfirewall firewall delete rule name=\$\{GC_RDP_RULE\}`/);
  });

  it('removes the legacy RDP rule only when the other edition is absent', () => {
    // Die Altregel wird nirgends direkt, sondern nur ueber den Define geloescht
    assert.equal(code.split('\n').filter(l => l.includes(LEGACY_RDP_RULE)).length, 1, 'Altregel ausserhalb des Defines');
    const rdp = macroBody('GC_CLEANUP_RDP_FIREWALL');
    const detect = rdp.indexOf('!insertmacro GC_DETECT_OTHER_EDITION');
    const legacyDelete = rdp.indexOf('name=${GC_LEGACY_RDP_RULE}');
    assert.ok(detect >= 0 && legacyDelete > detect, 'Erkennung muss vor dem Loeschen der Altregel laufen');
    assert.equal([...code.matchAll(/\$\{GC_LEGACY_RDP_RULE\}`/g)].length, 1);
    const m = rdp.match(/\$\{If\} \$6 == 0\n([\s\S]*?)\$\{Else\}\n([\s\S]*?)\$\{EndIf\}/);
    assert.ok(m, 'Verzweigung ueber $6 fehlt');
    assert.match(m[1], /delete rule name=\$\{GC_LEGACY_RDP_RULE\}/);
    assert.ok(!m[2].includes('delete rule'), 'Loeschen im Zweig "andere Edition vorhanden"');
    // Register, die GC_DETECT_OTHER_EDITION veraendert, werden gesichert
    for (const r of ['$1', '$3', '$4', '$5', '$6']) {
      assert.ok(rdp.includes('Push ' + r) && rdp.includes('Pop ' + r), r + ' nicht gesichert');
    }
  });

  it('never reads the user-writable kill-switch state file', () => {
    assert.ok(!/killswitch-state/i.test(code));
    // The only APPDATA path: deleting the fixed "Senden an -> GateDrop" shortcut.
    const sendTo = 'Delete "$APPDATA\\Microsoft\\Windows\\SendTo\\GateDrop.lnk"';
    assert.ok(!/APPDATA|LOCALAPPDATA/.test(code.split(sendTo).join('')));
  });

  it('escapes every PowerShell variable as $$ for NSIS', () => {
    for (const ps of psCommands()) {
    // Jedes $ im PowerShell-Teil muss verdoppelt sein
    const unescaped = ps.replace(/\$\$/g, '').match(/\$/g);
    assert.equal(unescaped, null, 'einfaches $ im PowerShell-Befehl: ' + ps);
    for (const v of ['ErrorActionPreference', 'ks', '_', 'p']) {
      assert.ok(ps.includes('$$' + v), 'PowerShell-Variable $' + v + ' fehlt/unescaped');
    }
    }
  });

  it('falls back to netsh and keeps the inbound part of the policy', () => {
    const body = macroBody('GC_CLEANUP_KILLSWITCH_FIREWALL');
    assert.match(body, /\$\{If\} \$3 == 10/);
    assert.match(body, /\$\{ElseIf\} \$3 == 0/);
    for (const p of ['domain', 'private', 'public']) {
      assert.match(body, new RegExp('!insertmacro GC_NETSH_RESTORE_OUTBOUND ' + p + '\\b'));
    }
    const restore = macroBody('GC_NETSH_RESTORE_OUTBOUND');
    for (const inbound of ['BlockInboundAlways', 'BlockInbound', 'AllowInbound', 'NotConfigured']) {
      assert.match(restore, new RegExp('GC_NETSH_RESTORE_OUTBOUND_IF \\$\\{PROFILE\\} ' + inbound + '\\n'));
    }
    const restoreIf = macroBody('GC_NETSH_RESTORE_OUTBOUND_IF');
    assert.match(restoreIf, /firewallpolicy \$\{INBOUND\},allowoutbound/);
  });

  it('netsh fallback covers every fixed rule name the core kill switch creates', (t) => {
    const src = coreKillswitchSource();
    if (!src) { t.skip('gatecontrol-client-core nicht gefunden'); return; }
    const names = new Set();
    // _plan() im Core legt sie mit allow('<Name>', …) an
    for (const m of src.matchAll(/\ballow\('([A-Za-z0-9_]+)',/g)) names.add('_Allow_' + m[1]);
    // LAN-Regeln werden in einer Schleife ueber feste Subnetze erzeugt
    const lan = src.match(/for \(const subnet of \[([^\]]+)\]\)/);
    assert.ok(lan, 'LAN-Subnetzliste im Core nicht gefunden');
    for (const s of lan[1].match(/'[^']+'/g)) {
      const suffix = s.slice(1, -1).replace(/[./]/g, '_');
      names.add('_Allow_LAN_' + suffix);
      names.add('_Allow_LAN_In_' + suffix);
    }
    assert.ok(names.size >= 18 && names.has('_Allow_WG_Endpoint') && names.has('_Allow_DHCP_In'), 'zu wenige Regelnamen aus dem Core extrahiert');
    // Namen im Makro GC_NETSH_DELETE_KS_RULES sind "${PREFIX}<Suffix>"
    const fallback = new Set([...macroBody('GC_NETSH_DELETE_KS_RULES').matchAll(/!insertmacro GC_NETSH_DELETE_KS_RULE \$\{PREFIX\}(\S+)/g)].map(m => m[1]));
    for (const n of names) assert.ok(fallback.has(n), 'Fallback-Loeschliste fehlt <Praefix>' + n);
  });

  it('references the app exe only by its real file name', () => {
    const exe = expectedExeFilename();
    // electron-builder: !define APP_EXECUTABLE_FILENAME "${PRODUCT_FILENAME}.exe"
    const resolved = instdirExeRefs().map(r => r.replace('${APP_EXECUTABLE_FILENAME}', exe));
    for (const ref of resolved) {
      assert.equal(ref, exe, 'falscher Exe-Pfad $INSTDIR\\' + ref + ' (erwartet ' + exe + ')');
    }
  });

  it('programs of Windows with their full path, never by a bare name', () => {
    const calls = [...code.matchAll(/(?:nsExec::\w+|ExecWait|Exec)\s+(['"`])([^\n]*)/g)].map((m) => m[2]);
    assert.ok(calls.length > 5);
    for (const c of calls) assert.match(c, /^"(?:\$SYSDIR\\|\$INSTDIR\\|\$\{GC_DRIVE_SYNC_EXE\}|\$[01]")/, c.slice(0, 80));
  });

  it('removes the folders for updates the app made, only on a real uninstall', () => {
    const body = macroBody('customUnInstall');
    const calls = [...body.matchAll(/!insertmacro GC_REMOVE_OWN_FOLDERS "\$\{(\w+)\}" "([^"]*)"/g)];
    assert.deepEqual(calls.map((c) => defines[c[1]]), ['GateControl Community Update', 'GateControl Community Dateien', 'GateControl Community Notausgang']);
    assert.ok(fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8').includes("openedDir('GateControl Community Dateien'"));
    const at = calls[0].index;
    const start = body.indexOf('${IfNot} ${isUpdated}');
    assert.ok(start >= 0 && at > start && at < body.lastIndexOf('${EndIf}'));
    assert.ok(!/RMDir \/r/.test(code) && !/Update\\\*/.test(code));
    const ps = macroBody('GC_REMOVE_OWN_FOLDERS').match(/-Command "([^"]*)"/)[1];
    assert.ok(ps.includes("'$PROGRAMFILES64\\${NAME}'+$$n"));
    assert.ok(ps.indexOf('if (-not $$ok) { continue }') < ps.indexOf('${CONTENT}') && ps.indexOf('${CONTENT}') < ps.indexOf('$$d.Delete()'));
    // every name the core may take, and the rights it gives
    const core = coreModule('src/utils/admin-dir.js');
    if (core) {
      const src = fs.readFileSync(core, 'utf8');
      const last = Number(src.match(/for \(let i = 1; i <= (\d+); i\+\+\)/)[1]);
      const names = ps.match(/foreach \(\$\$n in ([^)]*)\)/)[1].split(',').map((x) => x.slice(1, -1));
      assert.deepEqual(names, Array.from({ length: last }, (_, i) => (i ? ` ${i + 1}` : '')));
      assert.ok(ps.includes(`-ne ${Number(src.match(/const READ = '(0x[0-9a-f]+)'/)[1])}`));
    }
    // no link, no folder of somebody else, nothing below it, no module
    for (const need of ['-band 1024', 'AreAccessRulesProtected', 'GetOwner', "'S-1-5-32-544','S-1-5-18'"]) assert.ok(ps.includes(need), need);
    assert.ok(ps.indexOf('if (-not $$ok) { continue }') < ps.indexOf('.Delete()'));
    assert.ok(!/Delete\(\$\$true\)|AllDirectories|Remove-Item|Get-|Set-/.test(ps + calls[0][2]));
    // the folders of the people: only those, no link
    assert.match(calls[1][2], /GetDirectories\('S-1-\*'\)\) \{ if \(-not \(\[int\]\$\$f\.Attributes -band 1024\)\) \{ try \{ \$\$f\.Delete\(\$\$true\)/);
  });

  it('removes the autostart task the app registers, only on a real uninstall', () => {
    // src/main/autostart.js registers it (task from a task XML, see there)
    const { AUTOSTART_TASK } = require(path.join(ROOT, 'src', 'main', 'autostart.js'));
    assert.equal(AUTOSTART_TASK, 'GateControlCommunityAutostart');
    const body = macroBody('customUnInstall');
    const del = body.indexOf('schtasks.exe" /Delete /F /TN "' + AUTOSTART_TASK + '"');
    assert.ok(del > 0, 'customUnInstall loescht die Autostart-Aufgabe ' + AUTOSTART_TASK + ' nicht');
    // inside ${IfNot} ${isUpdated} ... ${EndIf}: an update keeps the task
    const start = body.indexOf('${IfNot} ${isUpdated}');
    const end = body.indexOf('${EndIf}', start);
    assert.ok(start >= 0 && start < del && del < end, 'Autostart-Aufgabe darf nur bei echter Deinstallation geloescht werden');
    // never the task of the other edition
    assert.ok(!code.includes('GateControlProAutostart'), 'Community-Deinstaller darf die Pro-Aufgabe nicht loeschen');
  });

  it('GateDrop: inbound TCP 47731 for the app exe, local subnet only, every profile; removed on uninstall', () => {
    assert.equal(defines.GC_GATEDROP_PORT, '47731');
    assert.equal(defines.GC_GATEDROP_RULE, 'GateControl Community GateDrop');
    const add = resolveDefines(macroBody('GC_GATEDROP_FIREWALL_ADD'));
    const rule = add.match(/add rule name="GateControl Community GateDrop"([^\n]*)/);
    assert.ok(rule, 'GateDrop-Regel fehlt');
    assert.match(rule[1], / dir=in /);
    assert.match(rule[1], / action=allow /);
    assert.match(rule[1], / protocol=TCP localport=47731 /);
    // every profile (home Wi-Fi is often "Public"), but only peers from the local subnet
    assert.match(rule[1], / remoteip=localsubnet /);
    assert.match(rule[1], / profile=any /);
    assert.doesNotMatch(rule[1], /remoteip=any|profile=(private|public|domain)/i);
    assert.match(rule[1], /program="\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"/);
    assert.ok(add.indexOf('delete rule name="GateControl Community GateDrop"') < add.indexOf('add rule'), 'alte Regel zuerst loeschen');
    assert.match(macroBody('customInstall'), /!insertmacro GC_GATEDROP_FIREWALL_ADD/);
    assert.match(macroBody('customUnInstall'), /!insertmacro GC_GATEDROP_FIREWALL_REMOVE/);
    assert.match(resolveDefines(macroBody('GC_GATEDROP_FIREWALL_REMOVE')), /delete rule name="GateControl Community GateDrop"/);
    assert.doesNotMatch(code, /GateControl Pro GateDrop/, 'Regel der anderen Edition');
    // the app recreates / repairs the same rule at runtime (core services/gatedrop-firewall.js)
    const editionsFile = coreModule('src/services/editions.js');
    if (editionsFile && typeof require(editionsFile).gatedropRuleName === 'function') {
      assert.equal(require(editionsFile).gatedropRuleName(EDITION), defines.GC_GATEDROP_RULE);
    }
  });

  it('GateDrop: the SendTo shortcut goes only on a real uninstall without the other edition', () => {
    const body = macroBody('customUnInstall');
    const at = body.indexOf('!insertmacro GC_GATEDROP_SENDTO_REMOVE');
    const start = body.indexOf('${IfNot} ${isUpdated}');
    const end = body.indexOf('${EndIf}', start);
    assert.ok(start >= 0 && start < at && at < end);
    const m = macroBody('GC_GATEDROP_SENDTO_REMOVE');
    assert.match(m, /!insertmacro GC_DETECT_OTHER_EDITION\s*\$\{If\} \$6 == 0\s*SetShellVarContext current\s*Delete "\$APPDATA\\Microsoft\\Windows\\SendTo\\GateDrop\.lnk"\s*SetShellVarContext all/);
  });

  it('release workflow patches the real app exe in win-unpacked', () => {
    const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
    const refs = [...wf.matchAll(/win-unpacked\/([^"'\n]+\.exe)/g)].map(m => m[1]);
    assert.ok(refs.length > 0, 'kein win-unpacked-Exe-Pfad in release.yml gefunden');
    for (const ref of refs) assert.equal(ref, expectedExeFilename());
  });
});
