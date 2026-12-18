"use strict";

// Один и тот же протокол для Electron UtilityProcess и Node.js child_process.fork.
function serve(createService) {
  const port = process.parentPort;
  if (!port && !process.send) throw new Error("Для запуска сервиса требуется канал IPC.");

  const send = message => {
    const packet = { v: 1, ...message };
    if (port) port.postMessage(packet);
    else if (process.connected) process.send(packet);
  };

  let service;
  let closing = false;

  async function shutdown() {
    if (closing) return;
    closing = true;
    try {
      await service?.close?.();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  }

  async function receive(packet) {
    if (closing || !packet || packet.v !== 1) return;
    if (packet.type === "close") return shutdown();
    if (packet.type === "init" && !service) {
      service = createService(packet.options, data => send({ type: "event", data }));
      send({ type: "ready" });
      return;
    }
    if (packet.type !== "request" || !Number.isSafeInteger(packet.id)) return;
    const { id, method, args } = packet;
    try {
      if (!service || !Array.isArray(args) || typeof method !== "string" ||
          !Object.hasOwn(service.methods, method)) throw new Error("Неизвестная операция сервиса.");
      const value = await service.methods[method](...args);
      send({ type: "reply", id, value });
    } catch (err) {
      send({ type: "reply", id, error: String(err.message || err) });
    }
  }

  if (port) port.on("message", event => receive(event.data));
  else process.on("message", receive).once("disconnect", shutdown);
  send({ type: "online" });
}

module.exports = { serve };
