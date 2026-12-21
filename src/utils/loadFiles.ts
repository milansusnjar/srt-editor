import { SrtFile } from "../types";
import { parseSrt } from "../srt";
import { decode, detectEncoding } from "../encoding";

export interface LoadResult {
  files: SrtFile[];
  errors: string[];
}

async function loadFile(file: File): Promise<SrtFile> {
  if (!/\.srt$/i.test(file.name)) throw new Error("not an .srt file");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error("could not be read");
  }
  const encoding = detectEncoding(bytes);
  const subtitles = parseSrt(decode(bytes, encoding));
  if (subtitles.length === 0) throw new Error("no subtitles found");
  return { name: file.name, encoding, originalEncoding: encoding, subtitles, originalSubtitles: subtitles };
}

/** Loads each file on its own, so one bad file does not block the others. */
export async function loadSrtFiles(list: File[]): Promise<LoadResult> {
  const results = await Promise.allSettled(list.map(loadFile));
  const files: SrtFile[] = [];
  const errors: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") files.push(result.value);
    else errors.push(`${list[i].name}: ${(result.reason as Error).message}`);
  });
  return { files, errors };
}
