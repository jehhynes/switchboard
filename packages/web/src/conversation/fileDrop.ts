// Files dragged onto the page from the computer go to the composer; a drop it cannot take is still kept from opening the file in the tab.

export interface FileDropInputs {
  /** The composer's host, marked as the drop target while files that it takes are dragged over the page. */
  host: HTMLElement;
  /** Whether the composer takes files now. */
  canAttach(): boolean;
  dropped(files: File[]): void;
  signal: AbortSignal;
}

export function fileDrop({ host, canAttach, dropped, signal }: FileDropInputs): void {
  const carriesFiles = (event: DragEvent): boolean => [...(event.dataTransfer?.types ?? [])].includes('Files');

  document.addEventListener(
    'dragover',
    (event) => {
      if (!carriesFiles(event)) {
        return;
      }

      event.preventDefault();
      host.classList.toggle('drop-target', canAttach());

      if (event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = canAttach() ? 'copy' : 'none';
      }
    },
    { signal },
  );
  document.addEventListener('dragleave', (event) => event.relatedTarget === null && host.classList.remove('drop-target'), { signal });
  document.addEventListener(
    'drop',
    (event) => {
      host.classList.remove('drop-target');

      if (!carriesFiles(event)) {
        return;
      }

      event.preventDefault();
      dropped([...(event.dataTransfer?.files ?? [])]);
    },
    { signal },
  );
}
