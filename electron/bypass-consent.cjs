"use strict";
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const WAIT_MS = 10000;

function createBypassConsent(now = () => performance.now()) {
  let pending = null;

  return {
    begin() {
      const token = randomUUID();
      pending = { token, availableAt: now() + WAIT_MS };
      return { token, waitMs: WAIT_MS };
    },
    cancel(token) {
      if (pending?.token === token) pending = null;
    },
    confirm(token, acknowledged) {
      if (!pending || pending.token !== token || acknowledged !== true || now() < pending.availableAt) {
        return false;
      }
      pending = null;
      return true;
    },
  };
}

module.exports = { createBypassConsent, WAIT_MS };
