import { ModalDialog } from "@/components/ui/modal-dialog";
import { useT } from "@/i18n/use-translation";

import { navigationMessages } from "./room-navigation.messages";

/**
 * Shown as shipped: this build reports the OS image and kernel it was cut
 * for, not the live machine, so the box stays a plain product identity card.
 */
const OS_VERSION = "Kan-Linux v0.8.8";
const KERNEL_VERSION = "7.4";

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const m = navigationMessages;
  return (
    <ModalDialog
      ariaLabel="Linger for Kan-Linux"
      onClose={onClose}
      size="sm"
      title="Linger for Kan-Linux"
    >
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-app-muted">{t(m.aboutOsVersion)}</dt>
        <dd className="m-0 text-app-ink">{OS_VERSION}</dd>
        <dt className="text-app-muted">{t(m.aboutKernelVersion)}</dt>
        <dd className="m-0 text-app-ink">{KERNEL_VERSION}</dd>
      </dl>
    </ModalDialog>
  );
}
