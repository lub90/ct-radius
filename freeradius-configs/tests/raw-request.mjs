// Sends one Access-Request without EAP, or a Status-Server request, to 127.0.0.1:1812, which eapol_test can't, and prints the code of the answer
// (2 accept, 3 reject) or "none" when none arrives. The password is invented; only the kind of request matters.
//   node raw-request.mjs <shared secret> pap|mschapv2|status signed|unsigned|forged [<client address>]
// signed: with a Message-Authenticator, forged: with a wrong one
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";

const [secret, method, signing, source = "127.0.0.1"] = process.argv.slice(2);
if (!secret || !["pap", "mschapv2", "status"].includes(method) || !["signed", "unsigned", "forged"].includes(signing)) {
  console.error("usage: raw-request.mjs <shared secret> pap|mschapv2|status signed|unsigned|forged [<client address>]");
  process.exit(2);
}

const attribute = (type, value) => Buffer.concat([Buffer.from([type, value.length + 2]), value]);
const microsoft = (type, value) => attribute(26, Buffer.concat([Buffer.from([0, 0, 1, 55]), attribute(type, value)]));

const authenticator = randomBytes(16);
const attributes = method === "status" ? [] : [attribute(1, Buffer.from("nora"))];
if (method === "pap") {
  const pad = createHash("md5").update(secret).update(authenticator).digest();
  const password = Buffer.alloc(16);
  password.write("Whatever1!");
  attributes.push(attribute(2, Buffer.from(password.map((b, i) => b ^ pad[i]))));
} else if (method === "mschapv2") {
  attributes.push(microsoft(11, randomBytes(16)), microsoft(25, Buffer.concat([Buffer.alloc(2), randomBytes(16), Buffer.alloc(8), randomBytes(24)])));
}
if (signing !== "unsigned") attributes.push(attribute(80, Buffer.alloc(16)));

const body = Buffer.concat(attributes);
const packet = Buffer.concat([Buffer.from([method === "status" ? 12 : 1, 1, 0, 0]), authenticator, body]);
packet.writeUInt16BE(packet.length, 2);
if (signing === "signed") createHmac("md5", secret).update(packet).digest().copy(packet, packet.length - 16);

if (signing === "forged") randomBytes(16).copy(packet, packet.length - 16);

const socket = createSocket("udp4");
const done = (result) => {
  console.log(result);
  socket.close();
  clearTimeout(timer);
};
const timer = setTimeout(() => done("none"), 2000);
socket.on("message", (answer) => done(answer[0]));
socket.bind(0, source, () => socket.send(packet, 1812, "127.0.0.1"));
