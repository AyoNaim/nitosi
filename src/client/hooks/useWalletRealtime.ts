import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatNairaFromKobo } from '../lib/format';
import { notify } from '../lib/notify';
import {
  fetchMerchantRealtimeToken,
  fetchUserWalletRealtimeToken,
  subscribeToPrivateRealtimeChannel,
  type RealtimeConnectionState,
} from '../lib/realtimeClient';

export function useWalletRealtime(options: {
  enabled: boolean;
  mode: 'CUSTOMER' | 'MERCHANT';
}) {
  const { enabled, mode } = options;
  const queryClient = useQueryClient();
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('DISCONNECTED');

  useEffect(() => {
    if (!enabled) {
      setConnectionState('DISCONNECTED');
      return;
    }

    const unsubscribe = subscribeToPrivateRealtimeChannel({
      fetchToken:
        mode === 'MERCHANT' ? fetchMerchantRealtimeToken : fetchUserWalletRealtimeToken,
      onEvent: (eventName, payload) => {
        if (mode === 'CUSTOMER') {
          void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
          void queryClient.invalidateQueries({ queryKey: ['customer-wallet-transactions'] });
          void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
          void queryClient.invalidateQueries({ queryKey: ['my-notifications'] });

          if (eventName === 'wallet:funding_confirmed') {
            const amountKobo = Number(payload.amountKobo ?? 0);
            if (Number.isFinite(amountKobo) && amountKobo > 0) {
              notify.success(
                'Wallet funded successfully',
                `${formatNairaFromKobo(amountKobo)} has been added to your Nítòsí wallet.`,
              );
            } else {
              notify.success('Wallet balance updated');
            }
          }
        } else {
          void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
          void queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
          if (eventName === 'merchant_wallet:payout_updated') {
            const status = typeof payload.status === 'string' ? payload.status : 'UPDATED';
            notify.info('Payout status updated', `Withdrawal transfer status: ${status}`);
          }
        }
      },
      onStateChange: (nextState) => {
        setConnectionState(nextState);
      },
      onReconnectNeeded: () => {
        if (mode === 'CUSTOMER') {
          void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
        } else {
          void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [enabled, mode, queryClient]);

  return { connectionState };
}
