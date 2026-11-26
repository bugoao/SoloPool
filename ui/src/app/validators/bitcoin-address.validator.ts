import { AbstractControl, ValidatorFn } from '@angular/forms';
import { isBitcoinAddress } from '@solo-pool/shared';
import type { BitcoinNetwork } from '@solo-pool/shared';

export function bitcoinAddressValidator(network?: BitcoinNetwork): ValidatorFn {
    return (control: AbstractControl): { [key: string]: any } | null => {

        if (isBitcoinAddress(control.value, network)) {
            return null;
        }
        return { ['bitcoin-address']: true };

    };
}
