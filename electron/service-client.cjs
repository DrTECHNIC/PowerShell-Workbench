"use strict";

// У каждого процесса своя таблица запросов. После сбоя команды не переотправляются.
function createClient({ name, launch, options, onEvent, onFailure, timeout = 25000 }) {
  let current = null;
  let closed = false;
  let sequence = 0;

  function start() {
    const child = launch();
    const pending = new Map();
    const instance = { child, pending, ready: false, exited: null };
    current = instance;

    function fail(error) {
      if (current !== instance) return;
      current = null;
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(error);
      }
      pending.clear();
      if (!closed) onFailure?.(error);
    }

    instance.exited = new Promise(resolve => {
      child.once("exit", code => {
        fail(new Error("Сервис «" + name + "» завершился (код " + code + ")."));
        resolve();
      });
    });

    instance.abort = error => {
      if (current !== instance) return;
      fail(error);
      child.kill();
    };
    instance.send = packet => {
      if (current !== instance) return;
      try {
        child.postMessage(packet);
      } catch (err) {
        instance.abort(err);
      }
    };
    child.on("error", () => instance.abort(new Error("Сбой сервиса «" + name + "».")));
    child.on("message", packet => {
      if (current !== instance) return;
      if (packet?.v !== 1) return instance.abort(new Error("Несовместимая версия протокола сервиса «" + name + "»."));
      if (closed) {
        if (packet.type === "event") onEvent?.(packet.data);
        if (packet.type === "online") instance.send({ v: 1, type: "close" });
        return;
      }
      if (packet.type === "online") {
        instance.send({ v: 1, type: "init", options });
      } else if (packet.type === "ready" && !instance.ready) {
        instance.ready = true;
        for (const request of pending.values()) instance.send(request.packet);
      } else if (packet.type === "event") {
        onEvent?.(packet.data);
      } else if (packet.type === "reply") {
        const request = pending.get(packet.id);
        if (!request) return;
        pending.delete(packet.id);
        clearTimeout(request.timer);
        if (packet.error) request.reject(new Error(packet.error));
        else request.resolve(packet.value);
      }
    });
    return instance;
  }

  async function call(method, ...args) {
    if (closed) throw new Error("Сервис «" + name + "» остановлен.");
    const instance = current || start();
    const id = ++sequence;
    const packet = { v: 1, type: "request", id, method, args };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        instance.abort(new Error("Сервис «" + name + "» не ответил вовремя."));
      }, timeout);
      instance.pending.set(id, { resolve, reject, timer, packet });
      if (instance.ready) instance.send(packet);
    });
  }

  async function close() {
    closed = true;
    const instance = current;
    if (!instance) return;
    const timer = setTimeout(() => instance.abort(new Error("Сервис остановлен.")), 6000);
    instance.send({ v: 1, type: "close" });
    try { await instance.exited; } finally { clearTimeout(timer); }
  }

  return { call, close };
}

module.exports = { createClient };
