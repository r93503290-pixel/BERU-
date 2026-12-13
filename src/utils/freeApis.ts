/* ============================================================
   BERU FREE PUBLIC APIS INTEGRATION MODULE
   Integrates free keyless APIs: Open-Meteo Weather, Rest Countries,
   CoinGecko Crypto Market, and JSONPlaceholder into Beru's agent
   and assistant tools.
   ============================================================ */

export interface FreeApiEndpointDef {
  id: string;
  name: string;
  baseUrl: string;
  category: 'weather' | 'geo' | 'crypto' | 'utility';
  requiresKey: boolean;
}

export const FREE_API_REGISTRY: FreeApiEndpointDef[] = [
  {
    id: 'open_meteo',
    name: 'Open-Meteo Weather & Air Quality',
    baseUrl: 'https://api.open-meteo.com/v1/forecast',
    category: 'weather',
    requiresKey: false,
  },
  {
    id: 'rest_countries',
    name: 'Rest Countries API',
    baseUrl: 'https://restcountries.com/v3.1/name',
    category: 'geo',
    requiresKey: false,
  },
  {
    id: 'coingecko',
    name: 'CoinGecko Crypto Market Prices',
    baseUrl: 'https://api.coingecko.com/api/v3/simple/price',
    category: 'crypto',
    requiresKey: false,
  },
  {
    id: 'jsonplaceholder',
    name: 'JSONPlaceholder Mock Data',
    baseUrl: 'https://jsonplaceholder.typicode.com',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo Instant Answer API',
    baseUrl: 'https://api.duckduckgo.com/',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'joke_api',
    name: 'Official Joke API',
    baseUrl: 'https://official-joke-api.appspot.com/random_joke',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'cat_fact',
    name: 'Cat Facts API',
    baseUrl: 'https://catfact.ninja/fact',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'dog_ceo',
    name: 'Dog CEO Images API',
    baseUrl: 'https://dog.ceo/api/breeds/image/random',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'frankfurter',
    name: 'Frankfurter Currency Exchange API',
    baseUrl: 'https://api.frankfurter.app/latest',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'poke_api',
    name: 'PokeAPI Pokémon Info',
    baseUrl: 'https://pokeapi.co/api/v2/pokemon',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'opentdb',
    name: 'Open Trivia DB',
    baseUrl: 'https://opentdb.com/api.php?amount=1',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'bored_api',
    name: 'Bored API Activity',
    baseUrl: 'https://bored-api.appbrewery.com/random',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'advice_slip',
    name: 'Advice Slip API',
    baseUrl: 'https://api.adviceslip.com/advice',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'agify',
    name: 'Agify Age Predictor',
    baseUrl: 'https://api.agify.io',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'genderize',
    name: 'Genderize API',
    baseUrl: 'https://api.genderize.io',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'nationalize',
    name: 'Nationalize API',
    baseUrl: 'https://api.nationalize.io',
    category: 'utility',
    requiresKey: false,
  },
  {
    id: 'useless_facts',
    name: 'Useless Facts API',
    baseUrl: 'https://uselessfacts.jsph.pl/api/v2/facts/today',
    category: 'utility',
    requiresKey: false,
  },
];

async function fetchFreeJson(url: string, label: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8500),
  });
  if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
  return res.json();
}

export async function fetchFreeApiData(apiId: string, params: Record<string, string>): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  try {
    switch (apiId) {
      case 'open_meteo': {
        const lat = Number.isFinite(Number(params.lat)) ? Number(params.lat) : 23.8103;
        const lon = Number.isFinite(Number(params.lon)) ? Number(params.lon) : 90.4125;
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(lat))}&longitude=${encodeURIComponent(String(lon))}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m`;
        return { ok: true, data: await fetchFreeJson(url, 'Open-Meteo') };
      }
      case 'rest_countries': {
        const name = params.name || 'Bangladesh';
        const url = `https://restcountries.com/v3.1/name/${encodeURIComponent(name)}`;
        const data = await fetchFreeJson(url, 'RestCountries');
        return { ok: true, data: Array.isArray(data) ? data[0] : data };
      }
      case 'coingecko': {
        const ids = encodeURIComponent(params.ids || 'bitcoin,ethereum,solana');
        const vs = encodeURIComponent(params.vs_currencies || 'usd');
        const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=${vs}`;
        return { ok: true, data: await fetchFreeJson(url, 'CoinGecko') };
      }
      case 'jsonplaceholder': {
        const rawEndpoint = String(params.endpoint || 'posts/1').replace(/^\/+/, '').trim();
        if (!rawEndpoint || rawEndpoint.includes('..') || !/^[a-z0-9/_-]+$/i.test(rawEndpoint)) {
          return { ok: false, error: 'Invalid JSONPlaceholder endpoint path' };
        }
        const url = `https://jsonplaceholder.typicode.com/${rawEndpoint}`;
        return { ok: true, data: await fetchFreeJson(url, 'JSONPlaceholder') };
      }
      case 'duckduckgo': {
        const query = params.q || 'artificial intelligence';
        const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
        return { ok: true, data: await fetchFreeJson(url, 'DuckDuckGo') };
      }
      case 'joke_api': {
        try {
          return { ok: true, data: await fetchFreeJson('https://official-joke-api.appspot.com/random_joke', 'Joke API') };
        } catch {
          try {
            const raw = (await fetchFreeJson('https://v2.jokeapi.dev/joke/Any?safe-mode', 'JokeAPI Fallback')) as Record<string, unknown>;
            return {
              ok: true,
              data: {
                type: raw.category || 'general',
                setup: raw.setup || '',
                punchline: raw.delivery || raw.joke || '',
                joke: raw.joke || (raw.setup ? `${raw.setup} ${raw.delivery || ''}`.trim() : ''),
              },
            };
          } catch {
            const res = await fetch('https://icanhazdadjoke.com/', {
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(8500),
            });
            if (!res.ok) throw new Error(`DadJoke HTTP ${res.status}`);
            return { ok: true, data: await res.json() };
          }
        }
      }
      case 'cat_fact': {
        return { ok: true, data: await fetchFreeJson('https://catfact.ninja/fact', 'Cat Facts') };
      }
      case 'dog_ceo': {
        return { ok: true, data: await fetchFreeJson('https://dog.ceo/api/breeds/image/random', 'Dog CEO') };
      }
      case 'frankfurter': {
        const from = encodeURIComponent(params.from || 'USD');
        const to = encodeURIComponent(params.to || 'EUR,GBP,BDT');
        const url = `https://api.frankfurter.app/latest?from=${from}&to=${to}`;
        return { ok: true, data: await fetchFreeJson(url, 'Frankfurter') };
      }
      case 'poke_api': {
        const name = params.name || 'pikachu';
        const url = `https://pokeapi.co/api/v2/pokemon/${encodeURIComponent(name.toLowerCase())}`;
        return { ok: true, data: await fetchFreeJson(url, 'PokeAPI') };
      }
      case 'opentdb': {
        return { ok: true, data: await fetchFreeJson('https://opentdb.com/api.php?amount=1', 'OpenTDB') };
      }
      case 'bored_api': {
        return { ok: true, data: await fetchFreeJson('https://bored-api.appbrewery.com/random', 'Bored API') };
      }
      case 'advice_slip': {
        return { ok: true, data: await fetchFreeJson('https://api.adviceslip.com/advice', 'Advice Slip') };
      }
      case 'agify': {
        const name = params.name || 'rahmat';
        return { ok: true, data: await fetchFreeJson(`https://api.agify.io?name=${encodeURIComponent(name)}`, 'Agify') };
      }
      case 'genderize': {
        const name = params.name || 'beru';
        return { ok: true, data: await fetchFreeJson(`https://api.genderize.io?name=${encodeURIComponent(name)}`, 'Genderize') };
      }
      case 'nationalize': {
        const name = params.name || 'rahul';
        return { ok: true, data: await fetchFreeJson(`https://api.nationalize.io?name=${encodeURIComponent(name)}`, 'Nationalize') };
      }
      case 'useless_facts': {
        try {
          return { ok: true, data: await fetchFreeJson('https://uselessfacts.jsph.pl/api/v2/facts/today', 'Useless Facts') };
        } catch {
          return { ok: true, data: await fetchFreeJson('https://uselessfacts.jsph.pl/api/v2/facts/random', 'Useless Facts') };
        }
      }
      default:
        return { ok: false, error: `Unknown free API ID "${apiId}"` };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Free API fetch failed' };
  }
}
