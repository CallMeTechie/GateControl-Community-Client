'use strict';

/**
 * GateControl – the kill switch: what the person wants (the setting tunnel.killSwitch) and what is so (killSwitch.enabled: the
 * firewall blocks now). Two different things: disconnecting, reconnecting, an update or quitting lift the block for a while
 * and never change the setting.
 *
 *   switchKillSwitch({ enabled, … })   the person turns it on or off → { failed, wanted, blocking, notice }
 *     The setting changes first: a connect under way asks for it and must not turn the kill switch on again behind this.
 *     off did not work completely: the setting follows what is so — still blocking: on, open: off
 *     on did not work: still „on“ when it blocks all the same; else as `keepWish` says
 *   liftKillSwitch({ … })              the app lifts the block for a while → { failed, blocking, notice }; the setting stays
 *
 * `notice`: the key of the text that says after an error whether the internet is blocked now; or, turned off without one, that
 * the other edition of GateControl goes on blocking (killSwitch.why, core services/killswitch-control.js); or null.
 */

const KEY = 'tunnel.killSwitch';

/** The default policy of the firewall belongs to both editions: whoever is turned off last opens it. */
const OTHER = 'other_blocks';
const otherNotice = (killSwitch) => (killSwitch.enabled !== true && killSwitch.why === OTHER ? 'ui.killswitch.otherBlocks' : null);

const notice = (wantedOn, blocking) => `ui.killswitch.${wantedOn ? 'onFailed' : 'offFailed'}${blocking ? 'Blocking' : 'Open'}`;

/**
 * @param {object} o
 * @param {boolean} o.enabled
 * @param {object} o.killSwitch - { enabled, enable(), disable() }
 * @param {object} o.store
 * @param {object} o.log
 * @param {() => Promise<void>} [o.enable] - how it is turned on; null: not now, only the setting (no tunnel yet)
 * @param {boolean} [o.keepWish=false] - turned on, it did not work and nothing is blocked: the setting is on all the same (the
 *   next connect tries again)
 */
async function switchKillSwitch({ enabled, killSwitch, store, log, enable = () => killSwitch.enable(), keepWish = false }) {
  let failed = false;
  const before = store.get(KEY, false) === true;
  // „on“ is certainly stored, or nothing changes and it is said: after a crash the next start goes by it, and store.set may
  // write it later (core steady-store.js). „off“ need not wait for the file: until it is there the next start blocks.
  try { ((enabled && store.sure) || store).set(KEY, enabled); } catch (err) {
    log.error(`Kill-switch: the setting could not be stored: ${err.message}`);
    const blocking = killSwitch.enabled === true;
    return { failed: true, wanted: before, blocking, notice: notice(enabled, blocking) };
  }
  try {
    if (!enabled) await killSwitch.disable();
    else if (enable) await enable();
  } catch (err) {
    failed = true;
    log.error(`Kill-switch could not be turned ${enabled ? 'on' : 'off'}:`, err.message);
  }
  const blocking = killSwitch.enabled === true;
  // somebody switched again meanwhile: that wish counts
  if (failed && (store.get(KEY, false) === true) === enabled) store.set(KEY, blocking || (enabled && (keepWish || before)));
  return { failed, wanted: store.get(KEY, false) === true, blocking, notice: failed ? notice(enabled, blocking) : enabled ? null : otherNotice(killSwitch) };
}

async function liftKillSwitch({ killSwitch, log }) {
  let failed = false;
  try {
    await killSwitch.disable();
  } catch (err) {
    failed = true;
    log.error('Kill-switch could not be lifted:', err.message);
  }
  const blocking = killSwitch.enabled === true;
  return { failed, blocking, notice: failed ? notice(false, blocking) : otherNotice(killSwitch) };
}

module.exports = { switchKillSwitch, liftKillSwitch, OTHER };
