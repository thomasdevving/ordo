import { useEffect, useRef, useState } from "react";
import { IconX } from "@tabler/icons-react";
import { useDevnetAccount } from "../chain/useTx";
import { markPromptSeen, promptSeen, useName } from "../data/social";
import { NameForm } from "./NameForm";

/**
 * After a wallet connects for the first time on this device, offer a
 * username once. Skipping is one click and is remembered per wallet.
 */
export function NamePrompt() {
  const { account } = useDevnetAccount();
  const name = useName(account?.address);
  const [closed, setClosed] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const address = account?.address ?? null;
  const show = !!account && name === null && closed !== address && !promptSeen(account.address);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (show && !d.open) d.showModal();
    if (!show && d.open) d.close();
  }, [show]);

  const close = () => {
    if (address) markPromptSeen(address);
    setClosed(address);
  };

  if (!account) return null;
  return (
    <dialog ref={dialog} className="name-dialog" aria-labelledby="name-title" onCancel={close}>
      {show && (
        <>
          <button type="button" className="icon-btn name-close" onClick={close} aria-label="Skip">
            <IconX size={18} />
          </button>
          <h2 id="name-title">Pick a username</h2>
          <p>Optional. It shows on the leaderboard and your public record instead of your wallet address. Your wallet signs a short message to prove it's yours: nothing goes onchain and it costs nothing.</p>
          <NameForm account={account} onDone={close} cancel="Skip for now" />
        </>
      )}
    </dialog>
  );
}
