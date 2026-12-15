import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act, within, fireEvent, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { creaSquadra, aggiungiGiocatore } from '@/db/teams';
import { creaPartita, creaSet, aggiornaStatoSet } from '@/db/matches';
import { salvaAzione, salvaRally } from '@/db/scouting';
import { useLiveMatchStore } from '@/store/liveMatchStore';
import { LiveScoutingScreen } from './LiveScoutingScreen';

async function creaRosterDaSei(teamId: string, prefisso: string) {
  const giocatori = [];
  for (let i = 1; i <= 6; i += 1) {
    giocatori.push(await aggiungiGiocatore({ teamId, numero: i, nome: `${prefisso}${i}`, ruolo: 'schiacciatore' }));
  }
  return giocatori;
}

// Verifica la via "derivata dalla ricezione" per l'ace: dopo origine/
// destinazione della battuta, tocca direttamente chi riceve (invece del tap
// diretto Ace #) e chiude con una ricezione in errore totale (valutazione '=').
async function registraAcePerSquadraAlServizio(
  user: ReturnType<typeof userEvent.setup>,
  giocatoreRicevente: { id: string },
) {
  await screen.findByText('Flottante');
  await user.click(screen.getByText('Flottante'));
  fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 10, clientY: 50 });
  fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 90, clientY: 50 });

  const markerRicevente = `giocatore-campo-${giocatoreRicevente.id}`;
  await waitFor(() => expect(screen.getByTestId(markerRicevente)).toHaveAttribute('data-attivo', 'true'));
  await user.click(screen.getByTestId(markerRicevente));
  await user.click(await screen.findByTestId('ricezione-valutazione-='));
}

async function contaRighe(tabella: string): Promise<number> {
  const { data } = await supabase.from(tabella).select('*');
  return data?.length ?? 0;
}

describe('LiveScoutingScreen', () => {
  beforeEach(() => {
    useLiveMatchStore.setState({ set: null, rallies: [], azioni: [], sostituzioni: [], timeouts: [] });
  });

  it('mostra punteggio 0:0, la formazione titolare e aggiorna il punteggio con la chiusura manuale', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('punteggio')).toHaveTextContent('0 : 0');
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent('P1: #1 A1');
    expect(screen.getByText('Flottante')).toBeInTheDocument();
    expect(screen.getByTestId('indicatore-set')).toHaveTextContent('Set 1 / 5');
    expect(screen.getByTestId('indicatore-set')).not.toHaveTextContent('decisivo');

    await user.click(screen.getByRole('button', { name: 'Punto A' }));
    expect(await screen.findByTestId('punteggio')).toHaveTextContent('1 : 0');
  });

  it('mostra la pallina accanto a chi e al servizio e la sposta quando cambia il servizio', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    expect(screen.getByTestId('indicatore-servizio-a')).toHaveTextContent('🏐');
    expect(screen.getByTestId('indicatore-servizio-b')).toHaveTextContent('');

    // B vince il rally mentre A serviva: side-out, ora serve B.
    await user.click(screen.getByRole('button', { name: 'Punto B' }));

    await waitFor(() => expect(screen.getByTestId('indicatore-servizio-b')).toHaveTextContent('🏐'));
    expect(screen.getByTestId('indicatore-servizio-a')).toHaveTextContent('');
  });

  it('segnala il set decisivo quando il numero del set corrisponde al formato', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 3, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 3,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    const indicatore = await screen.findByTestId('indicatore-set');
    expect(indicatore).toHaveTextContent('Set 3 / 3');
    expect(indicatore).toHaveTextContent('decisivo');
  });

  it('mostra a lato l\'efficienza attacco combinata (attacco+contrattacco) della prima linea attuale', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('punteggio');

    // A2 e' in zona2 (indice1, prima linea): un attacco perfetto e uno
    // murato per punto (contrattacco, stesso rally) danno 0% su 2 tentativi.
    await act(async () => {
      await useLiveMatchStore.getState().registraAzione({
        squadra: 'A', giocatoreId: giocatoriA[1].id, fondamentale: 'attacco', tipoBattuta: null,
        valutazione: '#', origine: { x: 30, y: 30 }, destinazione: { x: 70, y: 60 }, toccoMuro: false,
      });
    });

    const pannello = await screen.findByTestId('efficienza-prima-linea');
    expect(within(pannello).getByText(`#${giocatoriA[1].numero} ${giocatoriA[1].nome}`)).toBeInTheDocument();
    expect(pannello).toHaveTextContent('100% (1)');
    // A1 e' in zona1 (seconda linea, serve): non deve comparire nel pannello.
    expect(within(pannello).queryByText(`#${giocatoriA[0].numero} ${giocatoriA[0].nome}`)).not.toBeInTheDocument();
  });

  it('l\'efficienza attacco a lato conta anche gli attacchi dei set precedenti', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const formazioni = {
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A' as const,
    };
    const set1 = await creaSet({ matchId: match.id, numero: 1, ...formazioni });
    await salvaRally({ id: 'r-set1', setId: set1.id, numero: 1, squadraAlServizio: 'A', esito: null, chiusuraManuale: false });
    await salvaAzione({
      id: 'att-set1', rallyId: 'r-set1', setId: set1.id, ordine: 1, squadra: 'A', giocatoreId: giocatoriA[1].id,
      fondamentale: 'attacco', tipoBattuta: null, valutazione: '#', origine: { x: 30, y: 30 },
      destinazione: { x: 70, y: 60 }, toccoMuro: false, timestamp: '2026-09-16T10:00:00.000Z',
    });
    await aggiornaStatoSet(set1.id, 'concluso', 'A');
    const set2 = await creaSet({ matchId: match.id, numero: 2, ...formazioni });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set2.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    const pannello = await screen.findByTestId('efficienza-prima-linea');
    await waitFor(() => expect(pannello).toHaveTextContent('100% (1)'));
  });

  it('mostra a lato l\'efficienza attacco combinata della seconda linea attuale', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('punteggio');

    // A5 e' in zona5 (indice4, seconda linea): un contrattacco da dietro
    // andato a punto da' 100% su 1 tentativo.
    await act(async () => {
      await useLiveMatchStore.getState().registraAzione({
        squadra: 'A', giocatoreId: giocatoriA[4].id, fondamentale: 'attacco', tipoBattuta: null,
        valutazione: '#', origine: { x: 30, y: 30 }, destinazione: { x: 70, y: 60 }, toccoMuro: false,
      });
    });

    const pannello = await screen.findByTestId('efficienza-seconda-linea');
    expect(within(pannello).getByText(`#${giocatoriA[4].numero} ${giocatoriA[4].nome}`)).toBeInTheDocument();
    expect(pannello).toHaveTextContent('100% (1)');
    // A2 e' in zona2 (prima linea): non deve comparire nel pannello di seconda linea.
    expect(within(pannello).queryByText(`#${giocatoriA[1].numero} ${giocatoriA[1].nome}`)).not.toBeInTheDocument();
  });

  it('la distribuzione del palleggio resta cumulata tra i set, non solo quello in corso', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set1 = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    // Un attacco gia' registrato nel set 1 (gia' concluso, non e' quello
    // caricato in questa schermata).
    await salvaAzione({
      id: 'az-set1', rallyId: 'r-set1', setId: set1.id, ordine: 1, squadra: 'A',
      giocatoreId: giocatoriA[1].id, fondamentale: 'attacco', tipoBattuta: null, valutazione: '#',
      origine: { x: 30, y: 30 }, destinazione: { x: 70, y: 60 }, toccoMuro: false,
      timestamp: '2026-09-16T10:00:00.000Z',
    });

    const set2 = await creaSet({
      matchId: match.id, numero: 2,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set2.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('punteggio');

    // Un secondo attacco, questa volta nel set 2 (quello in corso), da un
    // altro giocatore.
    await act(async () => {
      await useLiveMatchStore.getState().registraAzione({
        squadra: 'A', giocatoreId: giocatoriA[2].id, fondamentale: 'attacco', tipoBattuta: null,
        valutazione: '#', origine: { x: 30, y: 30 }, destinazione: { x: 70, y: 60 }, toccoMuro: false,
      });
    });

    const pannello = await screen.findByTestId('distribuzione-palleggio');
    // Entrambi i giocatori compaiono, uno per set: 50%/50% sul totale partita.
    await waitFor(() => {
      expect(within(pannello).getByText(`#${giocatoriA[1].numero} ${giocatoriA[1].nome}`)).toBeInTheDocument();
    });
    expect(within(pannello).getByText(`#${giocatoriA[2].numero} ${giocatoriA[2].nome}`)).toBeInTheDocument();
    expect(pannello).toHaveTextContent('50% (1)');
  });

  it('mostra il libero al posto del centrale di seconda linea (cambio automatico)', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const libero = await aggiungiGiocatore({ teamId: squadraA.id, numero: 7, nome: 'Libero', ruolo: 'libero' });
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    // Palleggiatore = A1 in P1 (indice0). Giro schiacciatore-centrale:
    // P,S,C,O,S,C -> centrali agli offset 2 e 5, cioe' indice2 (zona3, a
    // rete: A3 resta visibile) e indice5 (zona6, seconda linea: A6 va
    // sostituito dal libero fin da subito, senza bisogno di rotazioni).
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
      paleggiatoreIdA: giocatoriA[0].id,
      giroA: 'schiacciatore-centrale',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    const rotazioneA = await screen.findByTestId('rotazione-a');
    expect(rotazioneA).toHaveTextContent('P3: #3 A3');
    expect(rotazioneA).toHaveTextContent(`P6: #7 ${libero.nome}`);
    expect(rotazioneA).not.toHaveTextContent('A6');
    expect(screen.getByTestId(`giocatore-campo-${libero.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`giocatore-campo-${giocatoriA[5].id}`)).not.toBeInTheDocument();
  });

  it('cambia il centrale in zona 1 col libero appena la squadra perde il servizio, senza aspettare la rotazione', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const libero = await aggiungiGiocatore({ teamId: squadraA.id, numero: 7, nome: 'Libero', ruolo: 'libero' });
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    // Palleggiatore (A1) in P5 (indice4): coi centrali a offset 2 e 5 dal
    // palleggiatore, finiscono a indice0 (zona1, A2) e indice3 (zona4, A5).
    // A al servizio: A2 deve poter battere, quindi resta visibile (non e'
    // ancora "seconda linea che riceve").
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: [
        giocatoriA[1].id, giocatoriA[2].id, giocatoriA[3].id, giocatoriA[4].id, giocatoriA[0].id, giocatoriA[5].id,
      ],
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
      paleggiatoreIdA: giocatoriA[0].id,
      giroA: 'schiacciatore-centrale',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    const rotazioneA = await screen.findByTestId('rotazione-a');
    expect(rotazioneA).toHaveTextContent('P1: #2 A2');

    // B vince il rally mentre A serviva: side-out a B, A NON ruota (la sua
    // formazione resta identica), ma A2 non deve piu' battere in questo
    // rally: il libero deve gia' prendere il suo posto in P1.
    await act(async () => {
      await useLiveMatchStore.getState().chiudiRallyManuale('punto_B');
    });

    expect(await screen.findByTestId('punteggio')).toHaveTextContent('0 : 1');
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent(`P1: #7 ${libero.nome}`);
    expect(screen.getByTestId('rotazione-a')).not.toHaveTextContent('A2');
    // Nessuna rotazione reale: gli altri titolari di A restano negli stessi slot.
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent('P4: #5 A5');
  });

  it('con 2 liberi in rosa chiede quale e entrato quando scatta il cambio automatico, poi permette di scambiarli', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const libero1 = await aggiungiGiocatore({ teamId: squadraA.id, numero: 7, nome: 'Libero1', ruolo: 'libero' });
    const libero2 = await aggiungiGiocatore({ teamId: squadraA.id, numero: 8, nome: 'Libero2', ruolo: 'libero' });
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    // Stessa formazione del test sopra (A6 in zona6, cambio automatico
    // attivo da subito), ma qui la squadra ha 2 liberi in rosa: nessuna
    // scelta pregressa (il roster ne ha solo 2, sotto la soglia dei 3 che fa
    // scattare "Scegli i liberi"), quindi serve chiederlo in live.
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
      paleggiatoreIdA: giocatoriA[0].id,
      giroA: 'schiacciatore-centrale',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    const modale = await screen.findByTestId('modal-scelta-libero');
    expect(modale).toHaveTextContent('Squadra A');
    await user.click(within(modale).getByRole('button', { name: `#${libero1.numero} ${libero1.nome}` }));

    expect(screen.queryByTestId('modal-scelta-libero')).not.toBeInTheDocument();
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent('P6: #7 Libero1');

    // Il pulsante di scambio, esterno alla sostituzione classica, alterna
    // sull'altro libero senza passare da aggiungiSostituzione.
    await user.click(screen.getByTestId('scambia-libero-a'));
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent(`P6: #${libero2.numero} ${libero2.nome}`);
    expect(screen.getByTestId('sostituzioni-a')).toHaveTextContent('Sostituzioni A: 0/8');

    await user.click(screen.getByTestId('scambia-libero-a'));
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent('P6: #7 Libero1');
  });

  it('completa il tap-flow battuta+ricezione e registra un ace che aggiorna il punteggio', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await registraAcePerSquadraAlServizio(user, giocatoriB[0]);

    await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0'));
    expect(await contaRighe('azioni')).toBe(2);
  });

  it('registra due ace consecutivi: il flusso riparte da capo dopo ogni chiusura di rally', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await registraAcePerSquadraAlServizio(user, giocatoriB[0]);
    await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0'));

    // Dopo il primo ace il passo atteso torna 'battuta' senza che il componente
    // BattutaFlow cambi tipo React: senza una key che forzi il remount, lo stato
    // interno (passo/tipoBattuta/scelte) resterebbe quello della battuta
    // precedente invece di ripartire da 'tipo'.
    await registraAcePerSquadraAlServizio(user, giocatoriB[0]);

    await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('2 : 0'));
    expect(await contaRighe('azioni')).toBe(4);
  });

  it('esegue una sostituzione e aggiorna la formazione in campo mostrata', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const liberoPanchina = await aggiungiGiocatore({ teamId: squadraA.id, numero: 15, nome: 'Libero1', ruolo: 'libero' });
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    expect(screen.getByTestId('sostituzioni-a')).toHaveTextContent('Sostituzioni A: 0/8');
    // Il tasto "Sostituzione" generico non c'e' piu': si apre dal contatore della squadra.
    expect(screen.queryByRole('button', { name: 'Sostituzione' })).not.toBeInTheDocument();
    await user.click(screen.getByTestId('sostituzioni-a'));
    expect(await screen.findByTestId('modal-sostituzione')).toHaveTextContent('Sostituzione squadra A');
    await user.selectOptions(screen.getByLabelText('Esce'), giocatoriA[2].id);
    await user.selectOptions(screen.getByLabelText('Entra'), liberoPanchina.id);
    await user.click(screen.getByRole('button', { name: 'Conferma' }));

    expect(screen.queryByTestId('modal-sostituzione')).not.toBeInTheDocument();
    expect(screen.getByTestId('rotazione-a')).toHaveTextContent('P3: #15 Libero1');
    expect(await screen.findByTestId('sostituzioni-a')).toHaveTextContent('Sostituzioni A: 1/8');
    expect(screen.getByTestId('sostituzioni-b')).toHaveTextContent('Sostituzioni B: 0/8');
  });

  it('mostra il banner di fine set al raggiungimento del punteggio target e permette di chiuderlo', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
          <Route path="/partite/:matchId/formazione" element={<div>Formazione</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    await act(async () => {
      for (let i = 0; i < 25; i += 1) {
        await useLiveMatchStore.getState().chiudiRallyManuale('punto_A');
      }
    });

    const banner = await screen.findByTestId('banner-fine-set');
    expect(banner).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(within(banner).getByRole('button', { name: 'Chiudi set' }));

    expect(await screen.findByText('Formazione')).toBeInTheDocument();
    const { data: setAggiornato } = await supabase.from('sets').select('*').eq('id', set.id).maybeSingle();
    expect(setAggiornato?.stato).toBe('concluso');
    expect(setAggiornato?.vincitore).toBe('A');
    expect(confirmSpy).toHaveBeenCalledWith('Sei sicuro di voler chiudere il set?');
    expect(useLiveMatchStore.getState().set).toBeNull();

    confirmSpy.mockRestore();
  });

  it('mostra la notifica di partita decisa quando il set appena chiuso raggiunge i set necessari, e permette di chiudere la partita', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 3, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set1 = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    await aggiornaStatoSet(set1.id, 'concluso', 'A');
    const set2 = await creaSet({
      matchId: match.id, numero: 2,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set2.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
          <Route path="/storico" element={<div>Storico</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    await act(async () => {
      for (let i = 0; i < 25; i += 1) {
        await useLiveMatchStore.getState().chiudiRallyManuale('punto_A');
      }
    });
    const banner = await screen.findByTestId('banner-fine-set');
    await user.click(within(banner).getByRole('button', { name: 'Chiudi set' }));

    const modale = await screen.findByTestId('modal-partita-decisa');
    expect(modale).toHaveTextContent('Squadra A ha vinto la partita');
    expect(modale).toHaveTextContent('2 - 0');

    await user.click(within(modale).getByRole('button', { name: 'Chiudi partita' }));

    expect(await screen.findByText('Storico')).toBeInTheDocument();
    const { data: partitaAggiornata } = await supabase.from('matches').select('*').eq('id', match.id).maybeSingle();
    expect(partitaAggiornata?.stato).toBe('conclusa');

    confirmSpy.mockRestore();
  });

  it('non chiude il set se la conferma viene annullata', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    await user.click(screen.getByRole('button', { name: 'Punto A' }));
    await screen.findByTestId('punteggio');
    await user.click(screen.getByRole('button', { name: 'Chiudi set' }));

    const { data: setInvariato } = await supabase.from('sets').select('*').eq('id', set.id).maybeSingle();
    expect(setInvariato?.stato).toBe('in_corso');
    expect(confirmSpy).toHaveBeenCalled();

    confirmSpy.mockRestore();
  });

  it('chiude la partita e ne aggiorna lo stato', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    await user.click(screen.getByRole('button', { name: 'Chiudi partita' }));

    const { data: partitaAggiornata } = await supabase.from('matches').select('*').eq('id', match.id).maybeSingle();
    expect(partitaAggiornata?.stato).toBe('conclusa');
    expect(confirmSpy).toHaveBeenCalledWith(
      'Sei sicuro di voler chiudere la partita? Non potrai più modificarla.',
    );

    confirmSpy.mockRestore();
  });

  it('apre il pannello statistiche e mostra le azioni registrate', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await registraAcePerSquadraAlServizio(user, giocatoriB[0]);
    await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0'));

    await user.click(screen.getByRole('button', { name: 'Statistiche' }));

    // Ricezione totalmente in errore ('=') -> ace, la battuta appaiata viene
    // derivata a '#' (vedi derivaValutazioneBattutaDaRicezione).
    expect(await screen.findByTestId(`stat-${giocatoriA[0].id}-battuta`)).toHaveTextContent('Pt 1 / Err 0');
  });

  it('dopo un attacco toccato dal muro, la striscia di correzione mostra e corregge l attacco (non il muro auto-derivato)', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('punteggio');

    // Stessa coppia attacco+muro che registra AttaccoMuroFlow su un tap
    // nella zona rossa (valutazione di default '+' -> muro '!').
    await act(async () => {
      await useLiveMatchStore.getState().registraDueAzioni(
        {
          squadra: 'A', giocatoreId: giocatoriA[0].id, fondamentale: 'attacco', tipoBattuta: null,
          valutazione: '+', origine: { x: 30, y: 30 }, destinazione: { x: 52, y: 40 }, toccoMuro: true,
        },
        {
          squadra: 'B', giocatoreId: giocatoriB[0].id, fondamentale: 'muro', tipoBattuta: null,
          valutazione: '!', origine: { x: 52, y: 40 }, destinazione: { x: 52, y: 40 }, toccoMuro: false,
        },
      );
    });

    const striscia = await screen.findByTestId('striscia-ultima-azione');
    expect(striscia).toHaveTextContent('attacco');
    expect(striscia).not.toHaveTextContent('muro');

    await user.click(within(striscia).getByTestId('correggi-valutazione-#'));

    await waitFor(() => {
      const azioni = useLiveMatchStore.getState().azioni;
      expect(azioni.find((a) => a.fondamentale === 'attacco')?.valutazione).toBe('#');
      expect(azioni.find((a) => a.fondamentale === 'muro')?.valutazione).toBe('=');
    });
  });

  it('chi riceve si schiera in ricezione prima della battuta, chi serve resta sulle zone fisse', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
      paleggiatoreIdA: giocatoriA[0].id, giroA: 'schiacciatore-centrale',
      paleggiatoreIdB: giocatoriB[0].id, giroB: 'schiacciatore-centrale',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('punteggio');

    // Squadra A serve: zona 4 fissa = (40, 10). Squadra B riceve, rotazione 1:
    // il giocatore in zona 3 (centrale) va in (circa) 61.5, 64.4 invece di (60, 50).
    const serve = await screen.findByTestId(`giocatore-campo-${giocatoriA[3].id}`);
    expect(serve).toHaveAttribute('data-x', '40');
    expect(serve).toHaveAttribute('data-y', '10');
    const riceve = screen.getByTestId(`giocatore-campo-${giocatoriB[2].id}`);
    expect(Number(riceve.getAttribute('data-x'))).toBeCloseTo(61.5, 0);
    expect(Number(riceve.getAttribute('data-y'))).toBeCloseTo(64.4, 0);
  });

  it('finito lo scambio battuta-ricezione entrambe le squadre vanno ai posti per ruolo', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
      paleggiatoreIdA: giocatoriA[0].id, giroA: 'schiacciatore-centrale',
      paleggiatoreIdB: giocatoriB[0].id, giroB: 'schiacciatore-centrale',
    });

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('punteggio');

    await act(async () => {
      await useLiveMatchStore.getState().registraDueAzioni(
        {
          squadra: 'A', giocatoreId: giocatoriA[0].id, fondamentale: 'battuta', tipoBattuta: 'flottante',
          valutazione: '+', origine: { x: 5, y: 80 }, destinazione: { x: 80, y: 50 }, toccoMuro: false,
        },
        {
          squadra: 'B', giocatoreId: giocatoriB[4].id, fondamentale: 'ricezione', tipoBattuta: null,
          valutazione: '+', origine: null, destinazione: null, toccoMuro: false,
        },
      );
    });

    // Entrambe in P1: la banda dietro (zona 5) va in 6, il centrale dietro (zona 6) va in 5.
    await waitFor(() => {
      expect(screen.getByTestId(`giocatore-campo-${giocatoriA[4].id}`)).toHaveAttribute('data-y', '50');
    });
    expect(screen.getByTestId(`giocatore-campo-${giocatoriA[4].id}`)).toHaveAttribute('data-x', '10');
    expect(screen.getByTestId(`giocatore-campo-${giocatoriA[5].id}`)).toHaveAttribute('data-y', '10');
    expect(screen.getByTestId(`giocatore-campo-${giocatoriB[4].id}`)).toHaveAttribute('data-x', '90');
    expect(screen.getByTestId(`giocatore-campo-${giocatoriB[4].id}`)).toHaveAttribute('data-y', '50');
    expect(screen.getByTestId(`giocatore-campo-${giocatoriB[5].id}`)).toHaveAttribute('data-y', '90');
  });

  it('apre il pannello Analisi live', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    await user.click(screen.getByRole('button', { name: 'Analisi live' }));

    expect(await screen.findByTestId('pannello-analisi-live')).toBeInTheDocument();
  });

  it('mostra il contatore dei timeout usati per ciascuna squadra', async () => {
    const squadraA = await creaSquadra('Volley Rossi');
    const squadraB = await creaSquadra('Volley Blu');
    const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
    const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
    const match = await creaPartita({
      data: '2026-09-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
      squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
    });
    const set = await creaSet({
      matchId: match.id, numero: 1,
      formazioneInizialeA: giocatoriA.map((g) => g.id),
      formazioneInizialeB: giocatoriB.map((g) => g.id),
      primaSquadraAlServizio: 'A',
    });
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
        <Routes>
          <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId('punteggio');
    expect(screen.getByTestId('timeout-a')).toHaveTextContent('Timeout A: 0/2');
    await user.click(screen.getByTestId('timeout-a'));
    expect(await screen.findByTestId('timeout-a')).toHaveTextContent('Timeout A: 1/2');
    expect(screen.getByTestId('timeout-b')).toHaveTextContent('Timeout B: 0/2');
    expect(await contaRighe('timeouts')).toBe(1);
  });

  describe('annulla e correzioni', () => {
    async function apriSet() {
      const squadraA = await creaSquadra('Volley Rossi');
      const squadraB = await creaSquadra('Volley Blu');
      const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
      const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
      const match = await creaPartita({
        data: '2026-10-09', squadraAId: squadraA.id, squadraBId: squadraB.id,
        squadraRiferimentoId: squadraA.id, formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
      });
      const set = await creaSet({
        matchId: match.id, numero: 1,
        formazioneInizialeA: giocatoriA.map((g) => g.id),
        formazioneInizialeB: giocatoriB.map((g) => g.id),
        primaSquadraAlServizio: 'A',
      });
      render(
        <MemoryRouter initialEntries={[`/partite/${match.id}/scouting/${set.id}`]}>
          <Routes>
            <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
          </Routes>
        </MemoryRouter>,
      );
      await screen.findByTestId('punteggio');
      return { set, giocatoriB, userEvent: userEvent.setup() };
    }

    it('Ruota campo gira il disegno, salva le coordinate vere e resta per quel set', async () => {
      const { set, giocatoriB, userEvent: user } = await apriSet();
      const b1 = () => screen.getByTestId(`giocatore-campo-${giocatoriB[0].id}`);
      // B1 e' in zona 1 della squadra B: (90, 10) nei dati.
      expect(b1().style.transform).toBe('translate(90px, 5px)');

      await user.click(screen.getByTestId('ruota-campo'));
      expect(screen.getByTestId('ruota-campo')).toHaveAttribute('aria-pressed', 'true');
      expect(b1().style.transform).toBe('translate(10px, 45px)');

      // Battuta di A toccata sul campo girato: partenza a destra, arrivo a sinistra.
      await user.click(await screen.findByText('Flottante'));
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 95, clientY: 50 });
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 20, clientY: 30 });
      await user.click(screen.getByText('Ace #'));
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(1));
      const { data } = await supabase.from('azioni').select('*');
      const battuta = (data as { origine: { x: number; y: number }; destinazione: { x: number; y: number } }[])[0];
      expect(battuta.origine).toEqual({ x: 5, y: 50 });
      expect(battuta.destinazione).toEqual({ x: 80, y: 70 });

      cleanup();
      render(
        <MemoryRouter initialEntries={[`/partite/${set.matchId}/scouting/${set.id}`]}>
          <Routes>
            <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
          </Routes>
        </MemoryRouter>,
      );
      expect(await screen.findByTestId('ruota-campo')).toHaveAttribute('aria-pressed', 'true');
    });

    it('Annulla toglie anche un punto dato con Punto A', async () => {
      const { userEvent: user } = await apriSet();
      await user.click(screen.getByRole('button', { name: 'Punto A' }));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0'));

      await user.click(screen.getByRole('button', { name: 'Annulla' }));

      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 0'));
      expect(await contaRighe('rallies')).toBe(0);
    });

    it("Errore B registra un errore generico di B, da' il punto ad A e si annulla", async () => {
      const { userEvent: user } = await apriSet();
      await user.click(screen.getByTestId('errore-generico-b'));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0'));
      expect(await contaRighe('azioni')).toBe(1);

      await user.click(screen.getByRole('button', { name: 'Annulla' }));

      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 0'));
      expect(await contaRighe('azioni')).toBe(0);
    });

    it('gira la squadra B dal pannello Correzioni senza cambiare il punteggio', async () => {
      const { userEvent: user } = await apriSet();
      expect(screen.getByTestId('rotazione-b')).toHaveTextContent('P5: #5 B5');

      await user.click(screen.getByTestId('apri-correzioni'));
      await user.click(await screen.findByTestId('ruota-b-avanti'));

      await waitFor(() => expect(screen.getByTestId('rotazione-b')).toHaveTextContent('P4: #5 B5'));
      expect(screen.getByTestId('rotazione-b')).toHaveTextContent('P6: #1 B1');
      expect(screen.getByTestId('rotazione-a')).toHaveTextContent('P5: #5 A5');
      expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 0');

      await user.click(screen.getByTestId('ruota-b-indietro'));
      await waitFor(() => expect(screen.getByTestId('rotazione-b')).toHaveTextContent('P5: #5 B5'));
    });

    it('corregge il punteggio dal pannello Correzioni e le azioni restano', async () => {
      const { userEvent: user } = await apriSet();
      await user.click(screen.getByRole('button', { name: 'Punto B' }));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 1'));

      await user.click(screen.getByTestId('apri-correzioni'));
      const campoA = await screen.findByTestId('correzione-punteggio-a');
      const campoB = screen.getByTestId('correzione-punteggio-b');
      await user.clear(campoA);
      await user.type(campoA, '7');
      await user.clear(campoB);
      await user.type(campoB, '3');
      await user.click(screen.getByTestId('applica-correzione-punteggio'));

      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('7 : 3'));
      expect(screen.queryByTestId('modal-correzioni')).not.toBeInTheDocument();
      expect(await contaRighe('rallies')).toBe(1);
      expect(await contaRighe('correzioni_punteggio')).toBe(1);

      await user.click(screen.getByRole('button', { name: 'Annulla' }));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 1'));
    });

    it('abbassa il punteggio con il tasto meno', async () => {
      const { userEvent: user } = await apriSet();
      await user.click(screen.getByRole('button', { name: 'Punto B' }));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 1'));
      await user.click(screen.getByRole('button', { name: 'Punto B' }));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 2'));

      await user.click(screen.getByTestId('apri-correzioni'));
      await user.click(await screen.findByTestId('correzione-b-meno'));
      expect(screen.getByTestId('correzione-punteggio-b')).toHaveValue(1);
      // Sotto zero non si va.
      expect(screen.getByTestId('correzione-a-meno')).toBeDisabled();
      await user.click(screen.getByTestId('applica-correzione-punteggio'));

      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 1'));
      expect(await contaRighe('rallies')).toBe(2);
    });

    it('il pulsante Applica resta spento se il punteggio non cambia o non e valido', async () => {
      const { userEvent: user } = await apriSet();
      await user.click(screen.getByTestId('apri-correzioni'));
      const applica = await screen.findByTestId('applica-correzione-punteggio');
      expect(applica).toBeDisabled();
      await user.type(screen.getByTestId('correzione-punteggio-a'), '2');
      expect(applica).toBeEnabled();
      await user.clear(screen.getByTestId('correzione-punteggio-a'));
      expect(applica).toBeDisabled();
    });

    it('Annulla durante una battuta toglie solo l ultimo tocco e lascia i punti gia dati', async () => {
      const { userEvent: user } = await apriSet();
      const punteggio = screen.getByTestId('punteggio');
      await user.click(screen.getByRole('button', { name: 'Punto A' }));
      await waitFor(() => expect(punteggio).toHaveTextContent('1 : 0'));

      await user.click(await screen.findByText('Flottante'));
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 5, clientY: 50 });
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 80, clientY: 50 });
      expect(screen.getByText('Ace #')).toBeInTheDocument();

      const annulla = screen.getByRole('button', { name: 'Annulla' });
      await user.click(annulla);
      expect(screen.getByText(/registrare la destinazione/)).toBeInTheDocument();
      expect(punteggio).toHaveTextContent('1 : 0');
      await user.click(annulla);
      await user.click(annulla);
      expect(screen.getByText('Salto spin')).toBeInTheDocument();
      expect(punteggio).toHaveTextContent('1 : 0');

      // Niente piu tocchi da togliere nella battuta: ora tocca al punto.
      await user.click(annulla);
      await waitFor(() => expect(punteggio).toHaveTextContent('0 : 0'));
    });

    it('Annulla dopo battuta e ricezione salvate riapre solo la valutazione della ricezione', async () => {
      const { giocatoriB, userEvent: user } = await apriSet();
      await user.click(await screen.findByText('Flottante'));
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 5, clientY: 50 });
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 80, clientY: 50 });
      await user.click(screen.getByTestId(`giocatore-campo-${giocatoriB[0].id}`));
      await user.click(screen.getByTestId('ricezione-valutazione-+'));
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(2));
      expect(screen.getByTestId('striscia-ultima-azione')).toHaveTextContent('ricezione #1 B1: +');

      await user.click(screen.getByRole('button', { name: 'Annulla' }));

      await waitFor(async () => expect(await contaRighe('azioni')).toBe(0));
      await user.click(await screen.findByTestId('ricezione-valutazione-#'));
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(2));
      const { data } = await supabase.from('azioni').select('*');
      const ricevuta = (data as { fondamentale: string; valutazione: string; giocatoreId: string; squadra: string }[])
        .find((a) => a.fondamentale === 'ricezione');
      expect(ricevuta).toMatchObject({ valutazione: '#', giocatoreId: giocatoriB[0].id, squadra: 'B' });
    });

    describe('Replay', () => {
      async function conBattutaERicezione() {
        const ctx = await apriSet();
        const { giocatoriB, userEvent: user } = ctx;
        await user.click(await screen.findByText('Flottante'));
        fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 5, clientY: 50 });
        fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 80, clientY: 50 });
        await user.click(screen.getByTestId(`giocatore-campo-${giocatoriB[0].id}`));
        await user.click(screen.getByTestId('ricezione-valutazione-+'));
        await waitFor(async () => expect(await contaRighe('azioni')).toBe(2));
        return ctx;
      }

      it('e disattivato quando il rally aperto non ha azioni', async () => {
        await apriSet();
        expect(screen.getByRole('button', { name: 'Replay' })).toBeDisabled();
      });

      it('con conferma elimina le azioni del rally aperto', async () => {
        const { userEvent: user } = await conBattutaERicezione();
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
        await user.click(screen.getByRole('button', { name: 'Replay' }));
        expect(confirmSpy).toHaveBeenCalledWith('L\'intero scambio verrà eliminato, continuare?');
        await waitFor(async () => expect(await contaRighe('azioni')).toBe(0));
        expect(screen.getByTestId('punteggio')).toHaveTextContent('0 : 0');
        confirmSpy.mockRestore();
      });

      it('se la conferma viene annullata non tocca nulla', async () => {
        const { userEvent: user } = await conBattutaERicezione();
        const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
        await user.click(screen.getByRole('button', { name: 'Replay' }));
        expect(confirmSpy).toHaveBeenCalled();
        expect(await contaRighe('azioni')).toBe(2);
        confirmSpy.mockRestore();
      });
    });

    it('dopo battuta+ricezione la striscia mostra i due codici e Annulla li toglie entrambi', async () => {
      const { giocatoriB, userEvent: user } = await apriSet();
      await user.click(await screen.findByText('Flottante'));
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 5, clientY: 50 });
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 80, clientY: 50 });
      await user.click(screen.getByTestId(`giocatore-campo-${giocatoriB[0].id}`));
      await user.click(screen.getByTestId('ricezione-valutazione-+'));
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(2));

      const evidenziati = await screen.findByTestId('codici-evidenziati');
      expect(within(evidenziati).getAllByTestId('codice')).toHaveLength(2);
      expect(evidenziati).toHaveTextContent('01SH');
      expect(evidenziati).toHaveTextContent('a01RH+');

      await user.click(screen.getByRole('button', { name: 'Annulla' }));
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(0));
      expect(screen.queryAllByTestId('codice')).toHaveLength(0);
    });

    it('con una bozza riaperta da Annulla evidenzia il gesto in corso, non un codice salvato', async () => {
      const { giocatoriB, userEvent: user } = await apriSet();
      await user.click(screen.getByRole('button', { name: 'Punto A' }));
      await waitFor(() => expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0'));
      const evidenziatiDi = () => screen.getAllByTestId('codice').filter((el) => el.dataset.evidenziato === 'true');
      expect(evidenziatiDi().map((el) => el.textContent)).toEqual(['*p01:00']);

      // Battuta + ricezione salvate, poi Annulla: la bozza riapre la valutazione della ricezione.
      await user.click(await screen.findByText('Flottante'));
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 5, clientY: 50 });
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 80, clientY: 50 });
      await user.click(screen.getByTestId(`giocatore-campo-${giocatoriB[0].id}`));
      await user.click(screen.getByTestId('ricezione-valutazione-+'));
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(2));
      const annulla = screen.getByRole('button', { name: 'Annulla' });
      await user.click(annulla);
      await waitFor(async () => expect(await contaRighe('azioni')).toBe(0));
      await screen.findByTestId('ricezione-valutazione-#');

      // Annulla ora toglie i tocchi della bozza: nessun codice salvato evidenziato.
      expect(evidenziatiDi()).toHaveLength(0);
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Battuta · ricezione #01');

      await user.click(annulla);
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Battuta · destinazione');
      await user.click(annulla);
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Battuta · origine');
      await user.click(annulla);
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Battuta · tipo');
      expect(evidenziatiDi()).toHaveLength(0);
      await user.click(annulla);

      // Bozza vuota: torna evidenziato il codice salvato che Annulla togliera'.
      expect(screen.queryByTestId('annulla-etichetta')).not.toBeInTheDocument();
      expect(evidenziatiDi().map((el) => el.textContent)).toEqual(['*p01:00']);
      expect(screen.getByTestId('punteggio')).toHaveTextContent('1 : 0');
    });

    it('durante un attacco a meta mostra il gesto in corso accanto ad Annulla', async () => {
      const { giocatoriB, userEvent: user } = await apriSet();
      await act(async () => {
        await useLiveMatchStore.getState().registraAzione({
          squadra: 'A', giocatoreId: useLiveMatchStore.getState().set!.formazioneInizialeA[0], fondamentale: 'battuta',
          tipoBattuta: 'flottante', valutazione: '+', origine: { x: 5, y: 50 }, destinazione: { x: 80, y: 50 }, toccoMuro: false,
        });
        await useLiveMatchStore.getState().registraAzione({
          squadra: 'B', giocatoreId: giocatoriB[0].id, fondamentale: 'ricezione', tipoBattuta: null,
          valutazione: '+', origine: null, destinazione: null, toccoMuro: false,
        });
      });
      await user.click(await screen.findByTestId(`giocatore-campo-${giocatoriB[2].id}`));
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Attacco #03');
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 80, clientY: 50 });
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Attacco #03 · origine');
      expect(screen.getAllByTestId('codice').filter((el) => el.dataset.evidenziato === 'true')).toHaveLength(0);
    });

    it('se Annulla toglie un timeout o una correzione di punteggio lo scrive accanto al tasto', async () => {
      const { userEvent: user } = await apriSet();
      await user.click(screen.getByTestId('timeout-a'));
      await waitFor(() => expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Timeout'));
      await user.click(screen.getByRole('button', { name: 'Annulla' }));
      await waitFor(() => expect(screen.queryByTestId('annulla-etichetta')).not.toBeInTheDocument());

      await user.click(screen.getByTestId('apri-correzioni'));
      await user.type(await screen.findByTestId('correzione-punteggio-a'), '2');
      await user.click(screen.getByTestId('applica-correzione-punteggio'));
      await waitFor(() => expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Correzione punteggio'));
    });

    it('se Annulla toglie una sostituzione scrive Cambio accanto al tasto', async () => {
      await apriSet();
      await act(async () => {
        const set = useLiveMatchStore.getState().set!;
        await useLiveMatchStore.getState().aggiungiSostituzione({
          squadra: 'A', giocatoreEsceId: set.formazioneInizialeA[2], giocatoreEntraId: 'riserva',
        });
      });
      await waitFor(() => expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Cambio'));
    });

    it('dopo una correzione di valutazione Annulla toglie la correzione e il codice torna come prima', async () => {
      const { giocatoriB, userEvent: user } = await apriSet();
      await act(async () => {
        await useLiveMatchStore.getState().registraAzione({
          squadra: 'B', giocatoreId: giocatoriB[0].id, fondamentale: 'attacco', tipoBattuta: null,
          valutazione: '+', origine: { x: 30, y: 30 }, destinazione: { x: 70, y: 60 }, toccoMuro: false,
        });
      });
      expect(await screen.findByTestId('codici-evidenziati')).toHaveTextContent('a01AH+');
      await user.click(await screen.findByTestId('correggi-valutazione-#'));
      await waitFor(() => expect(screen.getByTestId('codici-evidenziati')).toHaveTextContent('a01AH#'));

      await user.click(screen.getByRole('button', { name: 'Annulla' }));
      await waitFor(() => expect(screen.getByTestId('codici-evidenziati')).toHaveTextContent('a01AH+'));
      expect(screen.getAllByTestId('codice')).toHaveLength(1);
    });

    it('il Tabellino si apre sopra lo scouting e chiuso lascia intatti i tocchi non salvati', async () => {
      const { userEvent: user } = await apriSet();
      await user.click(await screen.findByText('Flottante'));
      fireEvent.click(screen.getByTestId('campo-da-gioco'), { clientX: 5, clientY: 50 });
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Battuta · origine');

      await user.click(screen.getByRole('button', { name: 'Tabellino' }));
      const overlay = await screen.findByTestId('overlay-tabellino');
      expect(await within(overlay).findByTestId('tabellino-A')).toBeInTheDocument();

      await user.click(within(overlay).getByRole('button', { name: 'Chiudi' }));
      expect(screen.queryByTestId('overlay-tabellino')).not.toBeInTheDocument();
      expect(screen.getByTestId('annulla-etichetta')).toHaveTextContent('Battuta · origine');
      expect(screen.getByText(/registrare la destinazione/)).toBeInTheDocument();
    });
  });

  describe('colonna e vista rotazioni', () => {
    async function preparaPartita(opzioni: { riferimentoA: boolean; palleggiatoreA: boolean }) {
      const squadraA = await creaSquadra('Volley Rossi');
      const squadraB = await creaSquadra('Volley Blu');
      const giocatoriA = await creaRosterDaSei(squadraA.id, 'A');
      const giocatoriB = await creaRosterDaSei(squadraB.id, 'B');
      const match = await creaPartita({
        data: '2026-10-16', squadraAId: squadraA.id, squadraBId: squadraB.id,
        squadraRiferimentoId: opzioni.riferimentoA ? squadraA.id : null,
        formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
      });
      const campiSet = {
        matchId: match.id,
        formazioneInizialeA: giocatoriA.map((g) => g.id),
        formazioneInizialeB: giocatoriB.map((g) => g.id),
        primaSquadraAlServizio: 'B' as const,
        paleggiatoreIdA: opzioni.palleggiatoreA ? giocatoriA[0].id : null,
        // Palleggiatore di B in zona 3.
        paleggiatoreIdB: giocatoriB[2].id,
      };
      return { match, giocatoriA, giocatoriB, campiSet };
    }

    function monta(matchId: string, setId: string) {
      render(
        <MemoryRouter initialEntries={[`/partite/${matchId}/scouting/${setId}`]}>
          <Routes>
            <Route path="/partite/:matchId/scouting/:setId" element={<LiveScoutingScreen />} />
          </Routes>
        </MemoryRouter>,
      );
    }

    it('senza squadra di riferimento e senza palleggiatore di A la colonna segue la squadra B', async () => {
      const { match, campiSet } = await preparaPartita({ riferimentoA: false, palleggiatoreA: false });
      const set = await creaSet({ ...campiSet, numero: 1 });
      monta(match.id, set.id);
      const colonna = await screen.findByTestId('colonna-rotazioni');
      expect(within(colonna).getByRole('button', { name: 'P3' })).toHaveAttribute('aria-current', 'true');
    });

    it('in amichevole la squadra di riferimento non fissa il lato: la vista mostra la scelta A/B', async () => {
      const squadra = await creaSquadra('Volley Rossi');
      const giocatori = await creaRosterDaSei(squadra.id, 'A');
      const altri = await creaRosterDaSei(squadra.id, 'X');
      const match = await creaPartita({
        data: '2026-10-16', squadraAId: squadra.id, squadraBId: squadra.id, squadraRiferimentoId: squadra.id,
        formatoSet: 5, puntiSet: 25, puntiSetDecisivo: 15,
      });
      const set = await creaSet({
        matchId: match.id, numero: 1,
        formazioneInizialeA: giocatori.map((g) => g.id),
        formazioneInizialeB: altri.map((g) => g.id),
        primaSquadraAlServizio: 'A',
        paleggiatoreIdA: giocatori[0].id,
        paleggiatoreIdB: altri[0].id,
      });
      monta(match.id, set.id);
      const user = userEvent.setup();
      const colonna = await screen.findByTestId('colonna-rotazioni');
      await user.click(within(colonna).getByRole('button', { name: 'P1' }));
      const vista = await screen.findByTestId('vista-rotazione');
      expect(within(vista).getByRole('button', { name: 'Squadra B' })).toBeInTheDocument();
    });

    it('la vista rotazione somma gli attacchi dei set precedenti e quelli del set in corso', async () => {
      const { match, giocatoriA, giocatoriB, campiSet } = await preparaPartita({ riferimentoA: true, palleggiatoreA: true });
      // A riceve con il palleggiatore in zona 1 e attacca: una volta per set.
      const attaccoDopoRicezione = async (setId: string) => {
        const rallyId = `${setId}-r1`;
        await salvaRally({ id: rallyId, setId, numero: 1, squadraAlServizio: 'B', esito: null, chiusuraManuale: false });
        const base = { rallyId, setId, toccoMuro: false, timestamp: '2026-10-16T10:00:00.000Z' };
        await salvaAzione({
          ...base, id: `${rallyId}-1`, ordine: 1, squadra: 'B', giocatoreId: giocatoriB[0].id, fondamentale: 'battuta',
          tipoBattuta: 'flottante', valutazione: '+', origine: { x: 95, y: 50 }, destinazione: { x: 20, y: 50 },
        });
        await salvaAzione({
          ...base, id: `${rallyId}-2`, ordine: 2, squadra: 'A', giocatoreId: giocatoriA[1].id, fondamentale: 'ricezione',
          tipoBattuta: null, valutazione: '+', origine: null, destinazione: null,
        });
        await salvaAzione({
          ...base, id: `${rallyId}-3`, ordine: 3, squadra: 'A', giocatoreId: giocatoriA[3].id, fondamentale: 'attacco',
          tipoBattuta: null, valutazione: '#', origine: { x: 45, y: 20 }, destinazione: { x: 80, y: 70 },
        });
      };
      const set1 = await creaSet({ ...campiSet, numero: 1 });
      await attaccoDopoRicezione(set1.id);
      await aggiornaStatoSet(set1.id, 'concluso', 'A');
      const set2 = await creaSet({ ...campiSet, numero: 2 });
      await attaccoDopoRicezione(set2.id);

      monta(match.id, set2.id);
      const user = userEvent.setup();
      const colonna = await screen.findByTestId('colonna-rotazioni');
      await user.click(within(colonna).getByRole('button', { name: 'P1' }));
      const vista = await screen.findByTestId('vista-rotazione');
      await waitFor(() => expect(vista).toHaveTextContent('2 attacchi'));
    });

    it('apre le mappe attacco dalla barra in alto', async () => {
      const { match, campiSet } = await preparaPartita({ riferimentoA: true, palleggiatoreA: true });
      const set = await creaSet({ ...campiSet, numero: 1 });
      monta(match.id, set.id);
      await screen.findByTestId('punteggio');
      const user = userEvent.setup();
      await user.click(screen.getByTestId('apri-mappe-attacco'));
      expect(await screen.findByTestId('pannello-mappe-attacco')).toBeInTheDocument();
      expect(screen.getByTestId('riepilogo-attacchi')).toHaveTextContent('0 attacchi');
      await user.click(within(screen.getByTestId('pannello-mappe-attacco')).getByRole('button', { name: 'Chiudi' }));
      expect(screen.queryByTestId('pannello-mappe-attacco')).not.toBeInTheDocument();
    });
  });
});
