'use strict';

/**
 * GateControl – der Start, bis das Fenster da ist. Der Kill-Switch sperrt schon vorher; scheitert oder hängt danach etwas, wäre
 * der PC sonst gesperrt, ohne dass etwas zu sehen ist.
 *
 *   const guard = createStartGuard({ store, log, free, tell, end });
 *   guard.blocksNow()                 gleich wird gesperrt → true. false: Beim letzten Mal kam der Start danach nicht bis zum
 *                                     Fenster; diesmal erst das Fenster, dann sperren. Das gilt für einen Start.
 *   await guard.step(name, fn)        ein Schritt, auf den nicht ohne Ende gewartet wird → 'ok' | 'failed' | 'late' (er läuft weiter)
 *   await guard.must(name, fn)        ohne ihn geht es nicht weiter: wirft, auch wenn er hängt
 *   guard.over()                      das Fenster ist da, oder jemand beendet die App
 *   await guard.fail(err)             es geht nicht weiter: fragen, ob die Sperre aufgehoben wird, oder aufheben; sagen, beenden; einmal
 *
 * ask(err) → 'free' | 'kept' (die Person hat es entschieden und weiß es) | null (es sperrt nichts)
 * free() → 'free' | 'other' (die andere App sperrt weiter) | 'required' (die Richtlinie schreibt die Sperre vor, sie bleibt); wirft, wenn es nicht ging
 */
const KEY = 'startUnfinished';
const STEP_MS = 15000;
const MUST_MS = 60000;
const FREE_MS = 30000;

/** Das Ergebnis, oder nach ms ein Fehler mit late: true. */
async function within(ms, fn) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`keine Antwort nach ${Math.round(ms / 1000)} s`), { late: true })), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * @param {object} o
 * @param {object} o.store
 * @param {object} o.log
 * @param {() => Promise<'free'|'required'>} o.free
 * @param {(err: Error) => Promise<'free'|'kept'|null>} [o.ask]
 * @param {(what: { err: Error, internet: 'free'|'required'|'unknown' }) => void} o.tell - wartet, bis es gelesen ist
 * @param {() => void} o.end
 */
function createStartGuard({ store, log, free, ask = async () => null, tell, end, stepMs = STEP_MS, mustMs = MUST_MS, freeMs = FREE_MS }) {
  let over = false;
  let failing = null;
  return {
    get isOver() { return over; },
    blocksNow() {
      if (store.get(KEY) === true) {
        store.delete(KEY);
        log.warn('Der letzte Start kam nicht bis zum Fenster: diesmal wird erst danach gesperrt');
        return false;
      }
      store.set(KEY, true);
      return true;
    },
    async step(name, fn) {
      try { await within(stepMs, fn); return 'ok'; } catch (err) {
        log.error(`Start, ${name}: ${err.message}`);
        return err.late ? 'late' : 'failed';
      }
    },
    async must(name, fn) {
      try { return await within(mustMs, fn); } catch (err) { throw Object.assign(err, { message: `${name}: ${err.message}` }); }
    },
    over() {
      if (over || failing) return;
      over = true;
      store.delete(KEY);
    },
    fail(err) {
      if (over) { log.error('Nach dem Start:', err); return Promise.resolve(); }
      failing = failing || (async () => {
        log.error('Der Start ist gescheitert:', err);
        let internet = 'unknown';
        try { if (await ask(err)) { end(); return; } } catch (e) { log.error('Die Frage nach der Sperre ging nicht:', e.message); }
        try { internet = await within(freeMs, free); } catch (e) { log.error('Die Sperre ließ sich nicht aufheben:', e.message); }
        try { tell({ err, internet }); } finally { end(); }
      })();
      return failing;
    },
  };
}

module.exports = { createStartGuard };
