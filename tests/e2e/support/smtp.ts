import net from "node:net";
import type { AddressInfo } from "node:net";

/** A throwaway SMTP server on 127.0.0.1 that keeps every message it receives. Nothing leaves this machine. */
export type Mail = { rcpt: string[]; data: string };

export function smtpSink(): Promise<{ port: number; mails: Mail[]; close: () => void }> {
  const mails: Mail[] = [];
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    let inData = false;
    let rcpt: string[] = [];
    let data = "";
    socket.write("220 sink\r\n");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          // Undo SMTP dot-stuffing: a line that starts with "." arrives as "..".
          data += buffer.slice(0, end).replace(/(^|\r\n)\.\./g, "$1.");
          buffer = buffer.slice(end + 5);
          mails.push({ rcpt, data });
          inData = false;
          rcpt = [];
          data = "";
          socket.write("250 ok\r\n");
          continue;
        }
        const i = buffer.indexOf("\r\n");
        if (i < 0) return;
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") socket.write("250-sink\r\n250 OK\r\n");
        else if (cmd === "RCPT") {
          rcpt.push(line.replace(/^.*<|>.*$/g, ""));
          socket.write("250 ok\r\n");
        } else if (cmd === "DATA") {
          inData = true;
          socket.write("354 go\r\n");
        } else if (cmd === "QUIT") {
          socket.end("221 bye\r\n");
          return;
        } else socket.write("250 ok\r\n");
      }
    });
    socket.on("error", () => {});
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as AddressInfo).port, mails, close: () => server.close() })));
}

/** The message body with quoted-printable soft breaks and escapes undone (nodemailer encodes long lines). */
export function decodeMail(data: string): string {
  return data.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}
