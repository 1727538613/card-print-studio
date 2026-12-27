function readWithFileReader(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("file-reader-failed"));
    reader.onabort = () => reject(reader.error ?? new Error("file-reader-aborted"));
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer)) {
        reject(new Error("file-reader-unexpected-result"));
        return;
      }
      resolve(new Uint8Array(reader.result));
    };
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Read a local Blob/File on old phone WebViews too. Some in-app browsers
 * either lack Blob.arrayBuffer or reject it for a picker-backed content URI;
 * FileReader is the older, much wider-supported API and can still read those
 * blobs. Keep the promise-based path first because it is the fastest modern
 * route, then fall back locally. No bytes leave the browser.
 */
export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    try {
      return new Uint8Array(await blob.arrayBuffer());
    } catch {
      // Fall through to FileReader. This also covers a transient native read
      // failure where the picker URI is readable through the legacy API.
    }
  }
  return readWithFileReader(blob);
}

/**
 * Read the first few bytes for content sniffing. If a provider's Blob slice
 * cannot be read, retry the original file instead of rejecting the whole
 * selection. The caller limits real files to 15 MiB, so that retry is small.
 */
export async function readBlobPrefix(blob: Blob, length: number): Promise<Uint8Array> {
  try {
    return await readBlobBytes(blob.slice(0, length));
  } catch (sliceError) {
    if (blob.size <= length) throw sliceError;
    return (await readBlobBytes(blob)).slice(0, length);
  }
}
