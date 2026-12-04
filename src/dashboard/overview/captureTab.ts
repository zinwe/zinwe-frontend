/**
 * "Add a screenshot of this page" (v1.6 HOME-01): one frame of the current tab through getDisplayMedia, no library.
 * Every track is stopped at once, so no "sharing this tab" bar is left. `hide` / `show` let the caller take its own
 * sheet out of the picture for the instant of the grab.
 */
export const canCaptureTab = (): boolean => typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Returns a PNG file, or null when the person cancelled or the browser refused. */
export async function captureTab(hide: () => void, show: () => void): Promise<File | null> {
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, preferCurrentTab: true } as DisplayMediaStreamOptions);
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    hide();
    await frame();
    await new Promise((r) => setTimeout(r, 150));
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    return blob ? new File([blob], "screenshot.png", { type: "image/png" }) : null;
  } catch {
    return null;
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    show();
  }
}
