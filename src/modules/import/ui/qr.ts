import type { ImportElements } from "./elements.ts";
import { failureFrom } from "../../../shared/util/failure.ts";
import { MAX_BATCH_INPUT_BYTES } from "../../../shared/model/limits.ts";

export type DecodeQr = (source: CanvasImageSource, width: number, height: number,
  canvas: HTMLCanvasElement, maxSide: number) => Promise<string | null>;

export function mountQrImport({
  dom, isRunning, showToast, replaceInputContent, decodeQrFromImage, captureScreens,
}: {
  dom: ImportElements;
  isRunning: () => boolean;
  showToast: (message: string, isError?: boolean) => void;
  replaceInputContent: (text: string) => boolean;
  decodeQrFromImage: DecodeQr;
  captureScreens: () => Promise<string[]>;
}) {
  let qrCaptureStream: MediaStream | null = null;
  let qrScanFrame: number | null = null;
  let qrScanCanvas: HTMLCanvasElement | null = null;
  let qrLastScanAt = 0;
  let qrScanBusy = false;
  let qrReturnFocus: HTMLElement | null = null;

  function qrCameraErrorMessage(error: unknown): string {
    const name =
      typeof error === "object" && error !== null && "name" in error
        ? String((error as { name?: unknown }).name)
        : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return "相机权限未获允许。请检查应用相机权限后重试。";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "没有找到可用相机。";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "相机正被其他应用占用，请关闭其他应用后重试。";
    }
    return "无法启动相机，请检查相机连接和权限。";
  }

  async function importQrImage(file: File) {
    if (file.size > MAX_BATCH_INPUT_BYTES) {
      showToast("图片文件超过 64 MiB 上限", true);
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      let content: string | null;
      try {
        content =
          (await decodeQrFromImage(
            bitmap,
            bitmap.width,
            bitmap.height,
            document.createElement("canvas"),
            4096,
          ))?.trim() ?? null;
      } finally {
        bitmap.close();
      }
      if (!content) {
        showToast("图片中未识别到二维码", true);
        return;
      }
      closeQrScanner();
      if (replaceInputContent(content)) showToast("已从图片读取二维码内容");
    } catch {
      showToast("无法读取图片，请选择有效的图片文件", true);
    }
  }

  function releaseQrCapture() {
    if (qrScanFrame !== null) {
      cancelAnimationFrame(qrScanFrame);
      qrScanFrame = null;
    }
    qrCaptureStream?.getTracks().forEach((track) => track.stop());
    qrCaptureStream = null;
    dom.qrScannerVideo.pause();
    dom.qrScannerVideo.srcObject = null;
    qrScanCanvas = null;
    qrLastScanAt = 0;
  }

  function closeQrScanner() {
    releaseQrCapture();
    if (dom.qrScannerDialog.open) dom.qrScannerDialog.close();
    const focusTarget = qrReturnFocus;
    qrReturnFocus = null;
    focusTarget?.focus({ preventScroll: true });
  }

  function showQrCaptureError(message: string, retryable = true) {
    releaseQrCapture();
    dom.qrScannerSourceOptions.hidden = false;
    dom.qrScannerPreview.hidden = true;
    dom.qrScannerStatus.textContent = message;
    dom.qrScannerStatus.hidden = false;
    dom.qrScannerSourceBack.hidden = true;
    dom.qrScannerRetry.hidden = !retryable;
    dom.qrScannerRetryLabel.textContent = "重试摄像头";
  }

  function returnToQrSourceOptions() {
    releaseQrCapture();
    dom.qrScannerSourceOptions.hidden = false;
    dom.qrScannerPreview.hidden = true;
    dom.qrScannerStatus.hidden = true;
    dom.qrScannerStatus.textContent = "";
    dom.qrScannerSourceBack.hidden = true;
    dom.qrScannerRetry.hidden = true;
  }

  async function scanQrVideoFrame(now: number) {
    qrScanFrame = null;
    if (!dom.qrScannerDialog.open || !qrCaptureStream) return;
    if (
      qrScanBusy ||
      now - qrLastScanAt < 180 ||
      dom.qrScannerVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      qrScanFrame = requestAnimationFrame(scanQrVideoFrame);
      return;
    }
    qrLastScanAt = now;
    qrScanBusy = true;

    try {
      const video = dom.qrScannerVideo;
      const maxSide = 1920;
      qrScanCanvas ??= document.createElement("canvas");
      const content = (await decodeQrFromImage(
        video,
        video.videoWidth,
        video.videoHeight,
        qrScanCanvas,
        maxSide,
      ))?.trim();
      if (!content) return;

      closeQrScanner();
      if (replaceInputContent(content)) showToast("已读取二维码内容");
    } catch {
      showQrCaptureError("读取相机画面失败，请重试。");
    } finally {
      qrScanBusy = false;
      if (dom.qrScannerDialog.open && qrCaptureStream && qrScanFrame === null) {
        qrScanFrame = requestAnimationFrame(scanQrVideoFrame);
      }
    }
  }

  async function startQrCamera() {
    releaseQrCapture();
    dom.qrScannerSourceOptions.hidden = true;
    dom.qrScannerPreview.hidden = true;
    dom.qrScannerStatus.hidden = false;
    dom.qrScannerStatus.textContent = "正在启动相机…";
    dom.qrScannerSourceBack.hidden = true;
    dom.qrScannerRetry.hidden = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error("camera_capture_unavailable");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      if (!dom.qrScannerDialog.open) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      qrCaptureStream = stream;
      stream.getVideoTracks().forEach((track) =>
        track.addEventListener(
          "ended",
          () => {
            if (qrCaptureStream !== stream || !dom.qrScannerDialog.open) return;
            showQrCaptureError("相机已停止。", false);
          },
          { once: true },
        ),
      );
      dom.qrScannerVideo.srcObject = stream;
      await dom.qrScannerVideo.play();
      if (!dom.qrScannerDialog.open) {
        releaseQrCapture();
        return;
      }
      dom.qrScannerPreview.hidden = false;
      dom.qrScannerStatus.textContent = "请将二维码放入取景框。";
      dom.qrScannerSourceBack.hidden = false;
      qrScanFrame = requestAnimationFrame(scanQrVideoFrame);
    } catch (error) {
      if (!dom.qrScannerDialog.open) {
        releaseQrCapture();
        return;
      }
      const message =
        error instanceof Error && error.message.endsWith("_unavailable")
          ? "当前运行环境不支持摄像头扫码。"
          : qrCameraErrorMessage(error);
      showQrCaptureError(message, !message.includes("不支持"));
    }
  }

  async function scanFullScreens() {
    if (isRunning() || !dom.qrScannerDialog.open) return;
    dom.qrScannerSourceOptions.hidden = true;
    dom.qrScannerPreview.hidden = true;
    dom.qrScannerStatus.hidden = false;
    dom.qrScannerStatus.textContent = "正在截取所有屏幕…";
    dom.qrScannerSourceBack.hidden = true;
    dom.qrScannerRetry.hidden = true;

    try {
      const screenshots = await captureScreens();
      let content: string | null = null;
      for (const encoded of screenshots) {
        const binary = atob(encoded);
        const bytes = Uint8Array.from(binary, (character) =>
          character.charCodeAt(0),
        );
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: "image/png" }),
        );
        try {
          content =
            (await decodeQrFromImage(
              bitmap,
              bitmap.width,
              bitmap.height,
              document.createElement("canvas"),
              4096,
            ))?.trim() ?? null;
        } finally {
          bitmap.close();
        }
        if (content) break;
      }

      if (!content) {
        dom.qrScannerSourceOptions.hidden = false;
        dom.qrScannerStatus.textContent =
          "全屏中未识别到二维码，可以重试或选择其他来源。";
        return;
      }
      closeQrScanner();
      if (replaceInputContent(content)) showToast("已从全屏读取二维码内容");
    } catch (error) {
      dom.qrScannerSourceOptions.hidden = false;
      dom.qrScannerStatus.textContent =
        failureFrom(error).message || "全屏扫描失败，请重试。";
    }
  }

  async function importQrCode() {
    if (isRunning() || dom.qrScannerDialog.open) return;
    const active = document.activeElement;
    qrReturnFocus = active instanceof HTMLElement
      ? (dom.importMenu.contains(active) ? dom.openButton : active)
      : dom.openButton;
    returnToQrSourceOptions();
    dom.qrScannerRetry.hidden = true;
    dom.qrScannerDialog.showModal();
  }

  function handleQrImageSelection() {
    const file = dom.qrImageInput.files?.[0];
    dom.qrImageInput.value = "";
    if (file) void importQrImage(file);
  }


  dom.importActions.qr.addEventListener("click", () => void importQrCode());
  dom.emptyImportQrButton.addEventListener("click", () => void importQrCode());
  dom.qrScannerClose.addEventListener("click", closeQrScanner);
  dom.qrScannerCancel.addEventListener("click", closeQrScanner);
  dom.qrScanScreenButton.addEventListener("click", () => void scanFullScreens());
  dom.qrSelectImageButton.addEventListener("click", () => dom.qrImageInput.click());
  dom.qrScanCameraButton.addEventListener("click", () => void startQrCamera());
  dom.qrImageInput.addEventListener("change", handleQrImageSelection);
  dom.qrScannerRetry.addEventListener("click", () => void startQrCamera());
  dom.qrScannerSourceBack.addEventListener("click", returnToQrSourceOptions);
  dom.qrScannerDialog.addEventListener("close", closeQrScanner);
  dom.qrScannerDialog.addEventListener("click", event => {
    if (event.target === dom.qrScannerDialog) closeQrScanner();
  });
}
