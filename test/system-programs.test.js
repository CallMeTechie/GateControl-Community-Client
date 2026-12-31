'use strict';

// Programs of Windows are started by their full path (core utils/windows-paths systemExe), never by a bare name.

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const NAMES = 'netsh|reg|powershell|pwsh|schtasks|ipconfig|explorer|cmdkey|mstsc|tasklist|taskkill|icacls|certutil|rundll32|cmd|wmic|sc|net|nslookup|route|ping|where';
const CALL = new RegExp(`\\b(?:\\w*exec\\w*|\\w*spawn\\w*|run|runCmd)\\(\\s*(['"\`])(?:${NAMES})(?:\\.exe)?\\1`, 'gi');

it('no program of Windows is started by its bare name', () => {
	const bad = [];
	assert.equal("execFileSync('cmdkey.exe', []); run('reg', [])".match(CALL).length, 2);
	for (const dir of ['main', 'services']) {
		const src = path.join(__dirname, '..', 'src', dir);
		if (!fs.existsSync(src)) continue;
		for (const f of fs.readdirSync(src, { recursive: true })) {
			if (!String(f).endsWith('.js')) continue;
			for (const m of fs.readFileSync(path.join(src, String(f)), 'utf8').matchAll(CALL)) bad.push(`${dir}/${f}: ${m[0]}`);
		}
	}
	assert.deepEqual(bad, []);
});
