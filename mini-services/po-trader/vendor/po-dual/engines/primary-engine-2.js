import { validateOhlcCandles, contextFault } from "../core/data-quality.js";
import { candleAnatomy, candleBodyAtLeastPercent, candlePattern, runtimeBollingerBands, runtimeStochastic, stochasticEvidenceReady, rsi, keltnerChannels } from "../indicators/technical.js";
export function runPrimaryEngine2(candles) {
  if (!Array.isArray(candles) || candles.length < 30)
    return { id:"E2", name:"Candle Action", decision:"NO TRADE", reason:"30 valid OHLC candles required.", score:null };
  const input = validateOhlcCandles(candles);
  if (!input.valid) return { id:"E2", name:"Candle Action", decision:"NO TRADE", reason:"Invalid OHLC candle geometry.", score:null };
  // The direct module can be called outside analyzeChart. Check the
  // original rows before numeric normalization discards pair/clock/closure.
  const issue=contextFault(candles);
  if(issue)return {id:"E2",name:"Candle Action",decision:"NO TRADE",reason:"Invalid OHLC context.",score:null,contextFault:issue};
  candles = input.candles;
  const closes=candles.map(x=>x.c),bb=runtimeBollingerBands(closes),stoch=runtimeStochastic(candles);
  if(!bb||!stoch)return {id:"E2",name:"Candle Action",decision:"NO TRADE",reason:"Bollinger/Stochastic warmup incomplete.",score:0};
  const last=candles.at(-1),recent=candles.slice(-5),up=recent.filter(c=>c.c>c.o).length,down=recent.filter(c=>c.c<c.o).length;
  const anatomy=candleAnatomy(last),pattern=candlePattern(candles),close=last.c;
  const bullPattern=["Bullish Engulfing","Hammer"].includes(pattern),bearPattern=["Bearish Engulfing","Shooting Star"].includes(pattern);
  const indicatorContext = {
    rsi14: rsi(closes, 14),
    keltner20_2: keltnerChannels(candles, 20, 2, 10),
    contributesToVotes: false
  };
  // Preserve display K/D but do not turn undefined raw percentages into
  // either confirmations or an absent opposing vote; fail E2 closed.
  if(!stochasticEvidenceReady(candles))
    return {id:"E2",name:"Candle Action",decision:"NO TRADE",score:0,
      reason:"Stochastic evidence unavailable: a required raw window has no valid price range.",
      anatomy,pattern,upCandles:up,downCandles:down,bollinger:bb,stochastic:stoch,
      indicatorContext,stochasticEvidenceReady:false};
  // Newly detected lost votes remain unavailable. If the independent
  // center comparison was already known invalid, retain its prior
  // reason/receipt and the oscillator conflict in the raw diagnostic.
  // Existing falsely present oscillator votes keep original precedence.
  const displayedStochVote=stoch.k>stoch.d&&stoch.k<80||stoch.k<stoch.d&&stoch.k>20;
  if(stoch.voteConflict===true&&(displayedStochVote||bb.positionSignVerified!==false))
    return {id:"E2",name:"Candle Action",decision:"NO TRADE",score:0,
      reason:"Stochastic direction is not numerically reliable.",
      anatomy,pattern,upCandles:up,downCandles:down,bollinger:bb,stochastic:stoch,
      indicatorContext,stochasticEvidenceReady:false};
  if(bb.positionSignVerified===false)
    return {id:"E2",name:"Candle Action",decision:"NO TRADE",score:0,
      reason:"Bollinger center position is not numerically reliable.",
      anatomy,pattern,upCandles:up,downCandles:down,bollinger:bb,stochastic:stoch,
      indicatorContext,bollingerPositionVerified:false};
  const bullVotes=(up>=4?1:0)+(bullPattern?1:0)+(stoch.k>stoch.d&&stoch.k<80?1:0)+(close>bb.middle?1:0);
  const bearVotes=(down>=4?1:0)+(bearPattern?1:0)+(stoch.k<stoch.d&&stoch.k>20?1:0)+(close<bb.middle?1:0);
  let decision="NO TRADE";
  if(bullVotes>=3&&bearVotes===0&&candleBodyAtLeastPercent(last,8))decision="BUY";
  if(bearVotes>=3&&bullVotes===0&&candleBodyAtLeastPercent(last,8))decision="SELL";
  return {id:"E2",name:"Candle Action",decision,score:decision==="BUY"?1:decision==="SELL"?-1:0,anatomy,pattern,upCandles:up,downCandles:down,bollinger:bb,stochastic:stoch,indicatorContext,votes:{bullish:bullVotes,bearish:bearVotes}};
}
