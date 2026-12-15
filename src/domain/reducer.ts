import { ruotaPosizioni, applicaSostituzione } from './rotation';
import type { Azione, CorrezionePunteggio, Rally, SetPallavolo, Sostituzione, Squadra } from './types';

export interface SetStatoDerivato {
  punteggioA: number;
  punteggioB: number;
  rotazioneA: string[];
  rotazioneB: string[];
  squadraAlServizio: Squadra;
  rallyApertoNumero: number;
}

type ChiaveChiusura = `${Azione['fondamentale']}:${Azione['valutazione']}`;

const TABELLA_CHIUSURA: Partial<Record<ChiaveChiusura, 'esecutore' | 'avversario'>> = {
  'battuta:#': 'esecutore',
  'battuta:=': 'avversario',
  'ricezione:=': 'avversario',
  'attacco:#': 'esecutore',
  'attacco:=': 'avversario',
  'attacco:/': 'avversario',
  'muro:#': 'esecutore',
  'muro:=': 'avversario',
  'muro:/': 'avversario',
  'errore:=': 'avversario',
};

/**
 * Vero quando la combinazione fondamentale+valutazione fa perdere il punto alla
 * squadra che ha eseguito l'azione (voce 'avversario' in `TABELLA_CHIUSURA`):
 * `battuta:=`, `ricezione:=`, `attacco:=`, `attacco:/` (murato per punto),
 * `muro:=`, `muro:/` (invasione).
 *
 * E' la definizione di "errore" usata dal livello statistiche (`domain/stats.ts`,
 * `domain/analysis.ts`): tenerla qui evita che la tabella delle chiusure e la
 * classificazione degli errori divergano quando si aggiungono simboli.
 */
export function perdePunto(
  fondamentale: Azione['fondamentale'],
  valutazione: Azione['valutazione'],
): boolean {
  return TABELLA_CHIUSURA[`${fondamentale}:${valutazione}` as ChiaveChiusura] === 'avversario';
}

/** Vero se l'azione chiude il rally a favore di chi la esegue (punto diretto). */
export function vincePunto(
  fondamentale: Azione['fondamentale'],
  valutazione: Azione['valutazione'],
): boolean {
  return TABELLA_CHIUSURA[`${fondamentale}:${valutazione}` as ChiaveChiusura] === 'esecutore';
}

export function squadraOpposta(squadra: Squadra): Squadra {
  return squadra === 'A' ? 'B' : 'A';
}

export function raggruppaPerRally(azioni: Azione[]): Map<string, Azione[]> {
  const mappa = new Map<string, Azione[]>();
  for (const azione of azioni) {
    const lista = mappa.get(azione.rallyId) ?? [];
    lista.push(azione);
    mappa.set(azione.rallyId, lista);
  }
  return mappa;
}

export function determinaEsitoAutomatico(azioniRally: Azione[]): 'punto_A' | 'punto_B' | null {
  for (const azione of azioniRally) {
    const chiave: ChiaveChiusura = `${azione.fondamentale}:${azione.valutazione}`;
    const risultato = TABELLA_CHIUSURA[chiave];
    if (risultato === 'esecutore') {
      return azione.squadra === 'A' ? 'punto_A' : 'punto_B';
    }
    if (risultato === 'avversario') {
      return squadraOpposta(azione.squadra) === 'A' ? 'punto_A' : 'punto_B';
    }
  }
  return null;
}

// Due rally con lo stesso numero non sono mai legittimi: nascono da un doppio
// tocco prima che il primo salvataggio finisse e raddoppierebbero il punto.
// Ne vale uno solo, quello con piu' azioni (a parita' il primo).
export function rallyUnici(rallies: Rally[], azioniPerRally: Map<string, Azione[]>): Rally[] {
  const perNumero = new Map<number, Rally>();
  for (const rally of rallies) {
    const attuale = perNumero.get(rally.numero);
    const nuoveAzioni = azioniPerRally.get(rally.id)?.length ?? 0;
    if (!attuale || nuoveAzioni > (azioniPerRally.get(attuale.id)?.length ?? 0)) {
      perNumero.set(rally.numero, rally);
    }
  }
  return [...perNumero.values()].sort((a, b) => a.numero - b.numero);
}

export function deriveSetState(
  set: SetPallavolo,
  rallies: Rally[],
  azioniPerRally: Map<string, Azione[]>,
  sostituzioni: Sostituzione[],
  correzioniPunteggio: CorrezionePunteggio[] = [],
): SetStatoDerivato {
  let rotazioneA = [...set.formazioneInizialeA];
  let rotazioneB = [...set.formazioneInizialeB];
  let squadraAlServizio = set.primaSquadraAlServizio;
  let punteggioA = 0;
  let punteggioB = 0;

  const rallyOrdinati = rallyUnici(rallies, azioniPerRally);

  const applicaSostituzioniDopo = (numeroRally: number) => {
    for (const sostituzione of sostituzioni.filter((s) => s.dopoRallyNumero === numeroRally)) {
      if (sostituzione.squadra === 'A') rotazioneA = applicaSostituzione(rotazioneA, sostituzione);
      else rotazioneB = applicaSostituzione(rotazioneB, sostituzione);
    }
  };

  for (const rally of rallyOrdinati) {
    applicaSostituzioniDopo(rally.numero - 1);

    const azioniRally = azioniPerRally.get(rally.id) ?? [];
    const esito = rally.chiusuraManuale ? rally.esito : determinaEsitoAutomatico(azioniRally);
    if (!esito) continue;

    const vincitore: Squadra = esito === 'punto_A' ? 'A' : 'B';
    if (vincitore === 'A') punteggioA += 1;
    else punteggioB += 1;

    if (vincitore !== squadraAlServizio) {
      if (vincitore === 'A') rotazioneA = ruotaPosizioni(rotazioneA);
      else rotazioneB = ruotaPosizioni(rotazioneB);
      squadraAlServizio = vincitore;
    }
  }

  const ultimoRally = rallyOrdinati[rallyOrdinati.length - 1];
  const ultimoNumero = ultimoRally?.numero ?? 0;
  applicaSostituzioniDopo(ultimoNumero);

  // L'ultimo rally dell'elenco puo' essere gia' chiuso (allora il rally
  // aperto e' quello successivo, non ancora creato) oppure essere esso
  // stesso il rally corrente ancora aperto (nessun esito determinato).
  let rallyApertoNumero: number;
  if (!ultimoRally) {
    rallyApertoNumero = 1;
  } else {
    const azioniUltimoRally = azioniPerRally.get(ultimoRally.id) ?? [];
    const esitoUltimoRally = ultimoRally.chiusuraManuale
      ? ultimoRally.esito
      : determinaEsitoAutomatico(azioniUltimoRally);
    rallyApertoNumero = esitoUltimoRally ? ultimoNumero + 1 : ultimoNumero;
  }

  for (const correzione of correzioniPunteggio) {
    punteggioA += correzione.deltaA;
    punteggioB += correzione.deltaB;
  }

  return {
    punteggioA: Math.max(0, punteggioA),
    punteggioB: Math.max(0, punteggioB),
    rotazioneA,
    rotazioneB,
    squadraAlServizio,
    rallyApertoNumero,
  };
}
