import { getElement } from "../../../shared/ui/element.ts";

export function getImportElements() {
  return {
    openButton: getElement<HTMLButtonElement>("open-import-button"),
    importDialog: getElement<HTMLDialogElement>("import-dialog"),
    importDialogClose: getElement<HTMLButtonElement>("import-dialog-close"),
    urls: getElement<HTMLTextAreaElement>("subscription-urls"),
    inputDropZone: getElement<HTMLDivElement>("input-drop-zone"),
    inputDropHint: getElement<HTMLDivElement>("input-drop-hint"),
    importClipboardButton: getElement<HTMLButtonElement>(
      "import-clipboard-button",
    ),
    importFileButton: getElement<HTMLButtonElement>("import-file-button"),
    importQrButton: getElement<HTMLButtonElement>("import-qr-button"),
    qrScannerDialog: getElement<HTMLDialogElement>("qr-scanner-dialog"),
    qrScannerSourceOptions: getElement<HTMLElement>("qr-scanner-source-options"),
    qrScanScreenButton: getElement<HTMLButtonElement>("qr-scan-screen-button"),
    qrSelectImageButton: getElement<HTMLButtonElement>("qr-select-image-button"),
    qrScanCameraButton: getElement<HTMLButtonElement>("qr-scan-camera-button"),
    qrImageInput: getElement<HTMLInputElement>("qr-image-input"),
    qrScannerPreview: getElement<HTMLDivElement>("qr-scanner-preview"),
    qrScannerVideo: getElement<HTMLVideoElement>("qr-scanner-video"),
    qrScannerStatus: getElement<HTMLParagraphElement>("qr-scanner-status"),
    qrScannerClose: getElement<HTMLButtonElement>("qr-scanner-close"),
    qrScannerCancel: getElement<HTMLButtonElement>("qr-scanner-cancel"),
    qrScannerSourceBack: getElement<HTMLButtonElement>("qr-scanner-source-back"),
    qrScannerRetry: getElement<HTMLButtonElement>("qr-scanner-retry"),
    qrScannerRetryLabel: getElement<HTMLButtonElement>("qr-scanner-retry").querySelector<HTMLSpanElement>(".button-label")!,
  };
}

export type ImportElements = ReturnType<typeof getImportElements>;
