import { describe, expect, it, vi } from 'vitest';
import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../src/App';
import { QueueApiClient } from '../src/services/apiClient';
import {
  QueueSpeechService,
  type SpeechAdapter,
} from '../src/services/speechService';
import { createGasHarness } from './helpers/gasHarness';

describe('Multi-client UI sync (2 Receptionist Browsers + 1 Read-Only TV Display) against Code.gs VM', () => {
  it('syncs patient registration, sequential tokens, max-4 TV waiting rule, read-only TV restrictions, announcements, and removal across clients', async () => {
    const gas = createGasHarness();
    gas.setupDatabase(undefined, 'staff-secret-1', 'tv-secret-2');
    const sharedFetch = gas.createFetchAdapter();

    // Separate API client instances simulating 3 distinct browser sessions
    const clientA = new QueueApiClient({
      scriptUrl: 'https://script.google.com/macros/s/simulated/exec',
      fetchImpl: sharedFetch,
    });
    const clientB = new QueueApiClient({
      scriptUrl: 'https://script.google.com/macros/s/simulated/exec',
      fetchImpl: sharedFetch,
    });
    let dropTvNetwork = false;
    const tvClient = new QueueApiClient({
      scriptUrl: 'https://script.google.com/macros/s/simulated/exec',
      fetchImpl: async (input, init) => {
        if (dropTvNetwork) {
          throw new Error('Simulated Wi-Fi outage');
        }
        return sharedFetch(input, init);
      },
    });

    const tvSpoken: string[] = [];
    const tvSpeechAdapter: SpeechAdapter = {
      isSupported: () => true,
      getVoices: () =>
        [{ lang: 'hi-IN', localService: true, name: 'Hindi' }] as SpeechSynthesisVoice[],
      speak: (text) => tvSpoken.push(text),
      cancel: vi.fn(),
    };
    const tvSpeech = new QueueSpeechService(tvSpeechAdapter);

    // Mount Receptionist A
    const viewA = render(
      <App apiClient={clientA} initialTvMode={false} pollIntervalMs={60000} />
    );
    const userA = userEvent.setup();
    await userA.type(
      within(viewA.container).getByLabelText(/Staff Passcode/i),
      'staff-secret-1'
    );
    await userA.click(within(viewA.container).getByRole('button', { name: /Queue kholein/i }));
    await within(viewA.container).findByRole('heading', { name: 'Dr Varun Agrawal' });

    // Mount Receptionist B (separate isolated container; clean sessionStorage first so it logs in independently)
    sessionStorage.clear();
    const containerB = document.createElement('div');
    document.body.appendChild(containerB);
    const viewB = render(
      <App apiClient={clientB} initialTvMode={false} pollIntervalMs={60000} />,
      { container: containerB }
    );
    const userB = userEvent.setup();
    await userB.type(
      within(viewB.container).getByLabelText(/Staff Passcode/i),
      'staff-secret-1'
    );
    await userB.click(within(viewB.container).getByRole('button', { name: /Queue kholein/i }));
    await within(viewB.container).findByRole('heading', { name: 'Dr Varun Agrawal' });

    // Generate pairing code on A and pair Read-Only TV C
    await userA.click(within(viewA.container).getByRole('button', { name: /Wi-Fi TV jodein/i }));
    await userA.click(
      within(viewA.container).getByRole('button', { name: /Naya Pairing Code Banayein/i })
    );
    const pairCodeEl = await within(viewA.container).findByText(/^[A-Z0-9]{6}$/);
    const pairCode = pairCodeEl.textContent!;
    await userA.click(within(viewA.container).getByRole('button', { name: /Band karein/i }));

    localStorage.clear();
    const containerTV = document.createElement('div');
    document.body.appendChild(containerTV);
    const viewTV = render(
      <App
        apiClient={tvClient}
        speechService={tvSpeech}
        initialTvMode={true}
        pollIntervalMs={120}
      />,
      { container: containerTV }
    );
    const userTV = userEvent.setup();
    await userTV.type(
      within(viewTV.container).getByLabelText(/TV Pairing Code/i),
      pairCode
    );
    await userTV.click(
      within(viewTV.container).getByRole('button', { name: /Read-Only TV Chalu Karein/i })
    );
    await within(viewTV.container).findByRole('heading', { name: 'Dr Varun Agrawal' });

    // Enable sound on TV Display
    await userTV.click(
      within(viewTV.container).getByRole('button', { name: /Awaaz chalu karein/i })
    );
    expect(tvSpeech.isEnabled()).toBe(true);

    // Verify TV Display C is strictly read-only (no add form, no call/recall/remove/reset controls)
    expect(
      within(viewTV.container).queryByPlaceholderText('Patient ka naam')
    ).toBeNull();
    expect(
      within(viewTV.container).queryByRole('button', { name: /Agla patient bulao/i })
    ).toBeNull();
    expect(
      within(viewTV.container).queryByRole('button', { name: /Waiting Clear Karein/i })
    ).toBeNull();

    // Register 5 patients from Browser A for Dr Varun Agrawal
    const nameInputA = within(viewA.container).getByPlaceholderText('Patient ka naam');
    const addBtnA = within(viewA.container).getByRole('button', { name: 'Jodo' });
    for (const pname of ['Asha', 'Bina', 'Chetan', 'Deepak', 'Esha']) {
      await userA.type(nameInputA, pname);
      await userA.click(addBtnA);
      await within(viewA.container).findByText(pname);
    }

    // Register 6th patient from Browser B for Dr Varun Agrawal -> must get token 6!
    const nameInputB = within(viewB.container).getByPlaceholderText('Patient ka naam');
    await userB.type(nameInputB, 'Farhan');
    await userB.click(within(viewB.container).getByRole('button', { name: 'Jodo' }));
    await within(viewB.container).findByText('Farhan');

    // TV Display C syncs automatically and enforces max 4 waiting per doctor
    const tvVarunPanel = within(viewTV.container).getByLabelText('Dr Varun Agrawal');
    await vi.waitFor(() => {
      expect(within(tvVarunPanel).getByText('Asha')).toBeInTheDocument();
      expect(within(tvVarunPanel).getByText('Deepak')).toBeInTheDocument();
      expect(within(tvVarunPanel).getByText('+2 aur patient waiting mein')).toBeInTheDocument();
    });
    expect(within(tvVarunPanel).queryByText('Esha')).toBeNull();
    expect(within(tvVarunPanel).queryByText('Farhan')).toBeNull();

    // Browser A calls next patient (Asha) -> TV announces Asha once
    const varunPanelA = within(viewA.container).getByLabelText('Dr Varun Agrawal');
    await userA.click(
      within(varunPanelA).getByRole('button', { name: /Agla patient bulao/i })
    );

    await vi.waitFor(() => {
      const callMsg = tvSpoken.find((t) => t.includes('टोकन नंबर 1, Asha'));
      expect(callMsg).toBeDefined();
    });
    expect(tvSpoken.filter((t) => t.includes('टोकन नंबर 1, Asha'))).toHaveLength(1);

    // Browser A recalls Asha -> TV announces Asha again
    await userA.click(
      within(varunPanelA).getByRole('button', { name: /Dobara bulao/i })
    );
    await vi.waitFor(() => {
      expect(tvSpoken.filter((t) => t.includes('टोकन नंबर 1, Asha'))).toHaveLength(2);
    });

    // Simulate network drop and recovery on TV Display C
    dropTvNetwork = true;
    await vi.waitFor(() => {
      expect(within(viewTV.container).getByText(/Reconnect/i)).toBeInTheDocument();
    });

    // While TV is offline, Browser B removes Bina (2-step Hatao confirmation)
    const varunPanelB = within(viewB.container).getByLabelText('Dr Varun Agrawal');
    const binaRow = within(varunPanelB).getByText('Bina').closest('li')!;
    await userB.click(within(binaRow).getByRole('button', { name: 'Hatao' }));
    await userB.click(within(binaRow).getByRole('button', { name: 'Pakka hatao?' }));
    await vi.waitFor(() => {
      expect(within(varunPanelB).queryByText('Bina')).toBeNull();
    });

    // Restore TV network -> TV recovers automatically and fetches full snapshot without Bina
    dropTvNetwork = false;
    await vi.waitFor(
      () => {
        expect(within(viewTV.container).getByText('Live Sync')).toBeInTheDocument();
        expect(within(tvVarunPanel).queryByText('Bina')).toBeNull();
        expect(within(tvVarunPanel).getByText('Farhan')).toBeInTheDocument();
      },
      { timeout: 3000 }
    );

    viewA.unmount();
    viewB.unmount();
    viewTV.unmount();
    containerB.remove();
    containerTV.remove();
  });
});
