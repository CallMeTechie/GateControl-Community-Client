'use strict';

// The windows of the way out of the kill switch (resources/notausgang), on a real Windows: what they say, a click, a picture
// (UI Automation). `ps(script)` runs Windows PowerShell and returns what it says.

const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
// the app's own window may have the same title: only one of PowerShell
const windowOf = (title) => `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $w = [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, '${title}'))) |
    Where-Object { (Get-Process -Id $_.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName -eq 'powershell' } | Select-Object -First 1`;

module.exports = (ps, title = 'GateControl Community') => {
  const WINDOW = windowOf(title);
  function seen() {
    const out = ps(`${WINDOW}
      if ($w) { $all = $w.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -and $_.Current.ClassName -in 'TextBlock','Button' }
        ConvertTo-Json -Compress @{ off = $w.Current.IsOffscreen; text = @($all | Where-Object { $_.Current.ClassName -eq 'TextBlock' } | ForEach-Object { $_.Current.Name }); buttons = @($all | Where-Object { $_.Current.ClassName -eq 'Button' } | ForEach-Object { $_.Current.Name }) } }`);
    return out ? JSON.parse(out) : null;
  }
  return {
    seen,
    /** How many of them there are */
    count: () => Number(ps(`${WINDOW.replace(' | Select-Object -First 1', '')}
      @($w).Count`)),
    async window(what = '', ms = 60000) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { const w = seen(); if (w && w.text.join(' ').includes(what)) return w; }
      return null;
    },
    click(n) {
      ps(`${WINDOW}
        $b = @($w.FindAll('Descendants', (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ClassNameProperty, 'Button'))))[${n}]
        $b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()`);
    },
    shot(dir, name) {
      if (!dir) return;
      fs.mkdirSync(dir, { recursive: true });
      ps(`${WINDOW}
        Add-Type -AssemblyName System.Drawing
        $r = $w.Current.BoundingRectangle
        $b = New-Object Drawing.Bitmap ([int]$r.Width), ([int]$r.Height)
        [Drawing.Graphics]::FromImage($b).CopyFromScreen([int]$r.X, [int]$r.Y, 0, 0, $b.Size)
        $b.Save('${path.join(dir, `${name}.png`)}')`);
    },
  };
};
