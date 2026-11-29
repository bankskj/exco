-- Debit orders that run off the main FNB account on a fixed day each month.
-- Powers Forecast → Debit orders: every debit by exact date for a chosen
-- month, the balance needed to meet them and a weekly running balance.
-- Seeded from the Feb–Nov 2026 FNB statements (amount = latest, or the
-- highest of the last three where the amount moves); edit on the tab.
CREATE TABLE IF NOT EXISTS debit_orders (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,               -- who collects, as shown on the tab
  narration   TEXT,                        -- how it shows on the bank statement
  day         INTEGER NOT NULL,            -- 1–31; 31 = last day of the month
  amount      REAL NOT NULL DEFAULT 0,     -- expected debit, incl VAT
  category    TEXT,                        -- e.g. Vehicle finance, Insurance
  active      INTEGER NOT NULL DEFAULT 1,
  notes       TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO debit_orders (id, name, narration, day, amount, category, notes) VALUES
 ('do-fnb-rvl',     'FNB revolving loan',        'Internal Debit Order Fnbrvlloan', 1, 7733.07, 'Loan repayment', NULL),
 ('do-wesbank',     'WesBank vehicle finance',   'Internal Debit Order WesBank_Fi', 1, 5053.12, 'Vehicle finance', NULL),
 ('do-virgin',      'Virgin Active',             'Magtape Debit Virgin Act',        1, 2559.00, 'Staff wellness', NULL),
 ('do-gigs',        'Gigs Broadband',            'Magtape Debit Gigs Broad',        1, 1090.00, 'Internet', NULL),
 ('do-xneelo',      'Xneelo (Multid) hosting',   'Magtape Debit Multid Forxneelo',  1, 5906.00, 'Hosting', 'Varies month to month; highest of the last three'),
 ('do-vodacom',     'Vodacom',                   'Magtape Debit Vodacom',           1, 7978.78, 'Telephone', 'Varies; highest of the last three'),
 ('do-santam',      'Santam',                    'Magtape Debit Santam',            1, 2362.50, 'Insurance', 'R4,725 in Oct 2026 (double month)'),
 ('do-fnblife',     'FNB Life',                  'Internal Debit Order Fnblife',    1,  831.37, 'Insurance', NULL),
 ('do-neotel',      'Neotel',                    'Magtape Debit Neotel',            1, 2229.18, 'Telephone', 'First seen Nov 2026'),
 ('do-fnbcard',     'FNB card account',          'Internal Debit Order FNB Card',   3, 1318.00, 'Bank charges', 'R36 most months, R1,318 in Oct 2026'),
 ('do-sendmarc',    'Sendmarc',                  'Magtape Debit Sendmarc',          7,  910.80, 'Software', NULL),
 ('do-vwfin',       'VW Financial Services',     'Magtape Debit Vw_Fin_Ser',       15, 5421.90, 'Vehicle finance', NULL),
 ('do-bidtrack',    'Bidtrack',                  'Magtape Debit Bidtrack',         15,  182.53, 'Vehicle tracking', NULL),
 ('do-outsurance',  'OUTsurance',                'Magtape Debit Outsurance',       15, 8618.45, 'Insurance', 'Up from R2,738 in Oct 2026; check the new premium'),
 ('do-webafrica',   'Web Africa fibre',          'Magtape Debit Web Africa',       31, 7439.03, 'Internet', 'Varies; highest of the last three'),
 ('do-onarmor',     'On Armor security',         'Magtape Debit Onarmorsec',       31,  735.89, 'Security', NULL),
 ('do-investec',    'Investec PB',               'Magtape Debit Investecpb',       31, 17301.06, 'Loan repayment', 'Since Aug 2026; confirm what this covers');

UPDATE app_meta SET value = '29' WHERE key = 'schema_version';
