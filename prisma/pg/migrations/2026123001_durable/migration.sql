-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "BotConfig" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "ssid" TEXT,
    "derivToken" TEXT,
    "lastPlatform" TEXT,
    "serverRegion" TEXT NOT NULL DEFAULT 'api-l',
    "demoMode" BOOLEAN NOT NULL DEFAULT true,
    "autoTrade" BOOLEAN NOT NULL DEFAULT false,
    "tradeAmount" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "minConfidence" INTEGER NOT NULL DEFAULT 65,
    "expirySeconds" INTEGER NOT NULL DEFAULT 60,
    "maxTrades" INTEGER NOT NULL DEFAULT 30,
    "maxConcurrent" INTEGER NOT NULL DEFAULT 2,
    "martingale" BOOLEAN NOT NULL DEFAULT false,
    "mgFactor" DOUBLE PRECISION NOT NULL DEFAULT 2,
    "mgMaxSteps" INTEGER NOT NULL DEFAULT 3,
    "stopLoss" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "takeProfit" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "selectedAssets" TEXT NOT NULL DEFAULT '[]',
    "newsFilter" BOOLEAN NOT NULL DEFAULT true,
    "dailyStopLoss" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dailyProfitTarget" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dynamicStake" BOOLEAN NOT NULL DEFAULT false,
    "adaptiveThresholds" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BotConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Trade" (
    "market" TEXT,
    "accountMode" TEXT,
    "engineVersion" TEXT,
    "lifecycle" TEXT,
    "signalId" TEXT,
    "quoteAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "exitQuoteAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "payout" DOUBLE PRECISION NOT NULL DEFAULT 92,
    "expirySeconds" INTEGER NOT NULL DEFAULT 60,
    "openPrice" DOUBLE PRECISION,
    "closePrice" DOUBLE PRECISION,
    "openTime" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closeTime" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'open',
    "profit" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "confidence" INTEGER NOT NULL DEFAULT 0,
    "isDemo" BOOLEAN NOT NULL DEFAULT true,
    "requestId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'bot',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Signal" (
    "market" TEXT,
    "accountMode" TEXT,
    "engineVersion" TEXT,
    "entryAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "candleAt" TIMESTAMP(3),
    "price" DOUBLE PRECISION,
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "confidence" INTEGER NOT NULL,
    "expirySeconds" INTEGER NOT NULL DEFAULT 60,
    "indicators" TEXT NOT NULL DEFAULT '{}',
    "acted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Signal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Strategy" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "author" TEXT NOT NULL DEFAULT 'user',
    "rules" TEXT NOT NULL,
    "stats" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Strategy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemoCheckpoint" (
    "id" TEXT NOT NULL,
    "offset" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "DemoCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReceiptQueue" (
    "seq" BIGSERIAL NOT NULL,
    "key" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "body" TEXT NOT NULL,

    CONSTRAINT "ReceiptQueue_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "Trade_signalId_key" ON "Trade"("signalId");

-- CreateIndex
CREATE UNIQUE INDEX "ReceiptQueue_key_key" ON "ReceiptQueue"("key");
