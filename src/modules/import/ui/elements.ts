import { getElement } from "../../../shared/ui/element.ts";

function importActionButtons(prefix: string) {
  return {
    clipboard: getElement<HTMLButtonElement>(`${prefix}-clipboard-button`),
    file: getElement<HTMLButtonElement>(`${prefix}-file-button`),
    qr: getElement<HTMLButtonElement>(`${prefix}-qr-button`),
  };
}

export function getImportElements() {
  const emptyActions = importActionButtons("empty-import");
  return {
    openButton: getElement<HTMLButtonElement>("open-import-button"),
    importMenu: getElement<HTMLElement>("import-menu"),
    importActions: importActionButtons("import"),
    emptyImportActions: getElement<HTMLDivElement>("empty-import-actions"),
    emptyImportClipboardButton: emptyActions.clipboard,
    emptyImportFileButton: emptyActions.file,
    emptyImportQrButton: emptyActions.qr,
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
    qrScannerRetryLabel: getElement<HTMLButtonElement>("qr-scanner-retry")
      .querySelector<HTMLSpanElement>(".button-label")!,
  };
}

export type ImportElements = ReturnType<typeof getImportElements>;
