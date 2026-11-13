/**
 * One frame from the camera for «посмотри на меня» (Rose: CAMERA). The camera opens for about a second, one picture is
 * taken and the camera closes again; nothing is recorded or kept running. Works only while Settings → camera is on
 * (the main process refuses the camera otherwise).
 */
export async function cameraFrame(maxWidth = 1280): Promise<string> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch {
    throw new Error('камера не открылась: проверь, что она подключена и не занята другой программой');
  }
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    // the first frames are dark while the camera sets its exposure
    await new Promise((r) => setTimeout(r, 900));
    const k = Math.min(1, maxWidth / (video.videoWidth || maxWidth));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round((video.videoWidth || 1280) * k);
    canvas.height = Math.round((video.videoHeight || 720) * k);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('не получилось снять кадр');
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}
