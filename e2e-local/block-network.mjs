// Loaded into Next.js and the worker during integration tests. Any connection
// that would leave this machine fails and is recorded.
import fs from "node:fs";
import net from "node:net";

const LOOPBACK = /^(localhost|127\.0\.0\.1|::1)$/;
const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === "object" ? options.host : typeof args[1] === "string" ? args[1] : undefined;
  if (host && !options.path && !LOOPBACK.test(host)) {
    fs.appendFileSync(process.env.BLOCKED_HOSTS_LOG, `${host}\n`);
    process.nextTick(() => this.destroy(new Error(`Blocked connection to ${host}`)));
    return this;
  }
  return connect.apply(this, args);
};
