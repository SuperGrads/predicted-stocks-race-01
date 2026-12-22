// Names the bot may trade, grouped by theme so that one story can never fill the whole book. The list was
// written by hand from actively traded US stocks before any back-test result was looked at.

const THEMES = {
  chips: 'NVDA AVGO AMD INTC QCOM MU TXN AMAT LRCX KLAC MRVL ARM SMCI TSM ASML',
  software: 'MSFT ADBE CRM ORCL PLTR SNOW CRWD PANW NET DDOG ZS SHOP PATH APP U IBM',
  internet: 'AMZN GOOGL META NFLX SPOT SNAP PINS RBLX RDDT EBAY',
  hardware: 'AAPL DELL HPE CSCO ANET',
  crypto: 'COIN MSTR MARA RIOT CLSK CIFR WULF CORZ IREN',
  fintech: 'HOOD SOFI PYPL AFRM UPST V MA AXP SCHW',
  banks: 'JPM BAC WFC C GS MS',
  cars: 'TSLA RIVN LCID F GM XPEV',
  china: 'BABA PDD JD',
  travel: 'UBER ABNB DASH DAL UAL AAL CCL RCL NCLH MAR',
  health: 'UNH JNJ PFE MRK LLY ABBV BMY AMGN GILD MRNA CVS HIMS TEM',
  oil: 'XOM CVX OXY SLB COP HAL DVN',
  power: 'SMR OKLO VST CEG NRG VRT ENPH FSLR',
  metals: 'FCX NEM NUE AA',
  industry: 'BA CAT DE GE HON LMT RTX',
  consumer: 'COST WMT TGT HD LOW NKE SBUX MCD KO PEP PG PM CHWY CVNA CELH GME DKNG',
  media: 'DIS CMCSA T VZ TMUS',
  quantum: 'IONQ RGTI QBTS',
  space: 'JOBY RKLB LUNR ASTS',
  aicloud: 'NBIS CRWV',
};

/** Theme of every stock the bot may hold. */
export const THEME_OF = new Map(
  Object.entries(THEMES).flatMap(([theme, names]) => names.split(' ').map((symbol) => [symbol, theme])),
);

export const STOCKS = [...THEME_OF.keys()];

/** The two funds that say which way the market has gone. The bot holds neither as a position. */
export const INDEXES = ['SPY', 'QQQ'];
