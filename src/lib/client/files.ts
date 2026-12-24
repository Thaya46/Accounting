const TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const MAX_BYTES = 4 * 1024 * 1024;
const LONGEST = 2400;

/** Phone photos are far bigger than reading them needs: made smaller here, turned the right way up. */
export async function prepareFile(file: File): Promise<File> {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_BYTES) throw new Error("is over 4 MB. Save a smaller PDF, or take photos of its pages.");
    return file;
  }
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("isn't a photo this browser can open. Use a JPEG, PNG or PDF.");
  }
  const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
  if (scale === 1 && file.size <= MAX_BYTES / 2 && TYPES.includes(file.type)) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(picture.width * scale);
  canvas.height = Math.round(picture.height * scale);
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
  if (!blob || blob.size > MAX_BYTES) throw new Error("is too big even after making it smaller.");
  return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
}

/** Runs a few at a time. */
export async function eachOf<T>(list: T[], work: (item: T) => Promise<void>, atOnce = 2) {
  const queue = [...list];
  await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
  }));
}

/** Sends one file as the form field `file`. The error it throws reads on from the file's name. */
export async function uploadFile<T>(url: string, file: File): Promise<T> {
  const body = new FormData();
  body.set("file", await prepareFile(file));
  const res = await fetch(url, { method: "POST", body, credentials: "same-origin" });
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? `couldn't be added (${res.status}).`);
  return data;
}
