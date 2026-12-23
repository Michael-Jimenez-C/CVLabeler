/** Archivo de un dataset: suelto, de una carpeta o dentro de un ZIP. Su contenido se lee solo cuando hace falta. */
export interface DatasetFile {
  path: string;
  size: number;
  file: () => Promise<File>;
}

const END = 0x06054b50;
const END64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const MAX32 = 0xffffffff;

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const view = async (blob: Blob, start: number, end: number) => new DataView(await blob.slice(start, end).arrayBuffer());

async function extract(zip: File, path: string, method: number, offset: number, compressed: number): Promise<File> {
  const header = await view(zip, offset, offset + 30);
  const start = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const data = zip.slice(start, start + compressed);
  if (method === 0) return new File([data], baseName(path));
  const inflated = await new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
  return new File([inflated], baseName(path));
}

/** Lee el índice de un ZIP (también ZIP64) sin descomprimirlo; las rutas llevan delante el nombre del ZIP. */
export async function readZip(zip: File): Promise<DatasetFile[]> {
  const invalid = () => new Error(`«${zip.name}» no es un ZIP válido o está incompleto`);
  const tailStart = Math.max(0, zip.size - 65_557);
  const tail = await view(zip, tailStart, zip.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) throw invalid();
  let size = tail.getUint32(end + 12, true);
  let start = tail.getUint32(end + 16, true);
  if (end >= 20 && tail.getUint32(end - 20, true) === END64_LOCATOR) {
    const at = Number(tail.getBigUint64(end - 12, true));
    const record = await view(zip, at, at + 56);
    if (record.byteLength < 56) throw invalid();
    size = Number(record.getBigUint64(40, true));
    start = Number(record.getBigUint64(48, true));
  }
  const index = await view(zip, start, start + size);
  if (index.byteLength !== size) throw invalid();
  const decoder = new TextDecoder();
  const files: DatasetFile[] = [];
  for (let at = 0; at + 46 <= size;) {
    if (index.getUint32(at, true) !== CENTRAL) throw invalid();
    const encrypted = index.getUint16(at + 8, true) & 1;
    const method = index.getUint16(at + 10, true);
    let compressed = index.getUint32(at + 20, true);
    let length = index.getUint32(at + 24, true);
    const nameLength = index.getUint16(at + 28, true);
    const extraLength = index.getUint16(at + 30, true);
    const commentLength = index.getUint16(at + 32, true);
    let offset = index.getUint32(at + 42, true);
    const name = decoder.decode(new Uint8Array(index.buffer, at + 46, nameLength)).replaceAll("\\", "/");
    const extraEnd = at + 46 + nameLength + extraLength;
    for (let extra = at + 46 + nameLength; extra + 4 <= extraEnd; extra += 4 + index.getUint16(extra + 2, true)) {
      if (index.getUint16(extra, true) !== 1) continue;
      // ZIP64: solo están presentes, y en este orden, los valores que no caben en 32 bits.
      let value = extra + 4;
      const next = () => { value += 8; return Number(index.getBigUint64(value - 8, true)); };
      if (length === MAX32) length = next();
      if (compressed === MAX32) compressed = next();
      if (offset === MAX32) offset = next();
    }
    at = extraEnd + commentLength;
    if (name.endsWith("/")) continue;
    if (encrypted) throw new Error(`«${zip.name}» está protegido con contraseña`);
    if (method !== 0 && method !== 8) throw new Error(`«${zip.name}» usa una compresión no admitida`);
    files.push({ path: `${zip.name}/${name}`, size: length, file: () => extract(zip, name, method, offset, compressed) });
  }
  return files;
}
