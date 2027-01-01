'use strict';

/**
 * Verbinden ohne Zutun der Person: beim Start und bei der Vorgabe „immer verbunden“. Das Netz ist dann oft noch nicht da, es
 * wird deshalb still wiederholt. Hat es mehrmals nicht geklappt, sagt die App einmal warum, und versucht es danach seltener
 * und wieder still weiter.
 *
 *   const auto = createAutoConnect({ flow, connect, log });
 *   auto.run()        bis verbunden ist oder jemand trennt; läuft es schon, ändert ein zweiter Aufruf nichts
 *   auto.active       es wird noch versucht, auch in der Pause dazwischen
 *   auto.quiet        ein Fehler gehört jetzt ins Protokoll, nicht ins Fenster
 *   auto.byHand()     die Person will jetzt verbinden: Was daraus wird, wird gesagt
 */
const QUIET = 5; // beim fünften Mal wird es gesagt
const PAUSE_MS = 5000;
const LATER_MS = 60000;

/**
 * @param {object} o
 * @param {object} o.flow - connection-flow: up, busy, stops
 * @param {() => Promise<boolean>} o.connect - ein Versuch → verbunden?
 * @param {object} o.log
 * @param {(ms: number) => Promise<void>} [o.sleep]
 */
function createAutoConnect({ flow, connect, log, sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); }) }) {
  let current = null; // { stops }: Seit dem Beginn hat niemand getrennt, solange die Zahl dieselbe ist
  let quiet = false;
  const counts = (run) => current === run && flow.stops === run.stops;
  return {
    get active() { return !!current && counts(current); },
    get quiet() { return quiet && !!current && counts(current); },
    byHand() { quiet = false; },
    async run() {
      if (current && counts(current)) return;
      const run = { stops: flow.stops };
      current = run;
      for (let n = 1; counts(run) && !flow.up; n++) {
        // Läuft gerade ein Verbinden der Person, wird nur darauf gewartet
        if (!flow.busy) quiet = n !== QUIET;
        log.info(`Verbinden ohne Zutun, Versuch ${n}`);
        let up = false;
        try { up = await connect(); } catch (err) { log.warn(`Verbinden ohne Zutun: ${err && err.message}`); }
        if (!flow.busy) quiet = false;
        if (up || !counts(run)) break;
        await sleep(n < QUIET ? PAUSE_MS : LATER_MS);
      }
      if (current === run) current = null;
    },
  };
}

module.exports = { createAutoConnect, QUIET, PAUSE_MS, LATER_MS };
