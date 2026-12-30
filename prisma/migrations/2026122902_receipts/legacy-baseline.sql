-- CreateTable
CREATE TABLE "BotConfig" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'main',
    "ssid" TEXT,
    "derivToken" TEXT,
    "lastPlatform" TEXT,
    "serverRegion" TEXT NOT NULL DEFAULT 'api-l',
    "demoMode" BOOLEAN NOT NULL DEFAULT true,
    "autoTrade" BOOLEAN NOT NULL DEFAULT false,
    "tradeAmount" REAL NOT NULL DEFAULT 1,
    "minConfidence" INTEGER NOT NULL DEFAULT 65,
    "expirySeconds" INTEGER NOT NULL DEFAULT 60,
    "maxTrades" INTEGER NOT NULL DEFAULT 30,
    "maxConcurrent" INTEGER NOT NULL DEFAULT 2,
    "martingale" BOOLEAN NOT NULL DEFAULT false,
    "mgFactor" REAL NOT NULL DEFAULT 2,
    "mgMaxSteps" INTEGER NOT NULL DEFAULT 3,
    "stopLoss" REAL NOT NULL DEFAULT 50,
    "takeProfit" REAL NOT NULL DEFAULT 100,
    "selectedAssets" TEXT NOT NULL DEFAULT '[]',
    "newsFilter" BOOLEAN NOT NULL DEFAULT true,
    "dailyStopLoss" REAL NOT NULL DEFAULT 0,
    "dailyProfitTarget" REAL NOT NULL DEFAULT 0,
    "dynamicStake" BOOLEAN NOT NULL DEFAULT false,
    "adaptiveThresholds" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Trade" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "asset" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "payout" REAL NOT NULL DEFAULT 92,
    "expirySeconds" INTEGER NOT NULL DEFAULT 60,
    "openPrice" REAL,
    "closePrice" REAL,
    "openTime" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closeTime" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'open',
    "profit" REAL NOT NULL DEFAULT 0,
    "confidence" INTEGER NOT NULL DEFAULT 0,
    "isDemo" BOOLEAN NOT NULL DEFAULT true,
    "requestId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'bot',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Signal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "asset" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "confidence" INTEGER NOT NULL,
    "expirySeconds" INTEGER NOT NULL DEFAULT 60,
    "indicators" TEXT NOT NULL DEFAULT '{}',
    "acted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Strategy" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "author" TEXT NOT NULL DEFAULT 'user',
    "rules" TEXT NOT NULL,
    "stats" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
