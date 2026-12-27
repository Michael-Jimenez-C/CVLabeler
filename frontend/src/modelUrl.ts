// Mismo mensaje que el backend (infrastructure/outbound.py).
export const LOCAL_URL_MESSAGE = "Este servidor no permite URLs locales o de red interna para los modelos";

// Detecta hosts locales evidentes sin consultar DNS; el backend comprueba además a qué direcciones resuelve el nombre.
export function isLocalUrl(value: string): boolean {
  let host: string;
  try { host = new URL(value.trim()).hostname.toLowerCase().replace(/\.$/, ""); }
  catch { return false; }
  if (host.startsWith("[")) return /^\[(::|f[cd]|fe[89ab])/.test(host);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return !host.includes(".") || /\.(localhost|local|internal)$/.test(host);
}
