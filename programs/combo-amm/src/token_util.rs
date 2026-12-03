use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, TransferChecked};

pub fn transfer<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
    decimals: u8,
    signer: Option<&[&[&[u8]]]>,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let accounts = TransferChecked {
        from: from.clone(),
        mint: mint.clone(),
        to: to.clone(),
        authority: authority.clone(),
    };
    let ctx = match signer {
        Some(s) => CpiContext::new_with_signer(*token_program.key, accounts, s),
        None => CpiContext::new(*token_program.key, accounts),
    };
    token_interface::transfer_checked(ctx, amount, decimals)
}
