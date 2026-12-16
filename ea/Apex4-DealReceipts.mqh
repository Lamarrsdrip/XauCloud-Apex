#ifndef APEX4_NATIVE_DEAL_RECEIPTS_MQH
#define APEX4_NATIVE_DEAL_RECEIPTS_MQH

// Read-only broker attribution. No order sends, position changes, or HTTP in
// this include. The caller posts ApexDealsWire to the reporting-only route.
#define APEX_DEALS_BATCH 20
#define APEX_DEALS_LOOKBACK_SEC 604800
#define APEX_DEALS_CLOCK_JOURNAL_SEC 30

struct ApexDealStored
{
   ulong ticket;
   string json;
   bool acknowledged;
};
struct ApexDealClockSpan
{
   long from,through,offset;
};
ApexDealStored apexDealStored[];
ApexDealClockSpan apexDealClockSpans[];
string apexDealSpool="";
string apexDealScope="";
long apexDealClockWrite=0;
ulong apexDealScanAt=0;
bool apexDealHistoryDeferred=false;

string ApexDealQuote(string text)
{
   StringReplace(text,"\\","\\\\");
   StringReplace(text,"\"","\\\"");
   StringReplace(text,"\r","\\r");
   StringReplace(text,"\n","\\n");
   StringReplace(text,"\t","\\t");
   return "\""+text+"\"";
}

int ApexDealFind(const ulong ticket)
{
   for(int i=0;i<ArraySize(apexDealStored);i++)
      if(apexDealStored[i].ticket==ticket)return i;
   return -1;
}

void ApexDealRemember(const ulong ticket,const string json)
{
   if(ticket==0||ApexDealFind(ticket)>=0)return;
   const int i=ArraySize(apexDealStored);
   if(ArrayResize(apexDealStored,i+1,128)!=i+1)return;
   apexDealStored[i].ticket=ticket;
   apexDealStored[i].json=json;
   apexDealStored[i].acknowledged=false;
}

bool ApexDealParseId(const string raw,ulong &id)
{
   const int n=StringLen(raw);
   if(n<1||n>20)return false;
   id=0;
   const ulong max=ULONG_MAX;
   for(int i=0;i<n;i++)
   {
      const ushort ch=StringGetCharacter(raw,i);
      if(ch<48||ch>57||(i==0&&ch==48))return false;
      const ulong digit=(ulong)(ch-48);
      if(id>(max-digit)/10)return false;
      id=id*10+digit;
   }
   return id>0;
}

void ApexDealClockRemember(const long from,const long through,const long offset)
{
   if(from<=0||through<from||MathAbs((double)offset)>14*3600)return;
   const int n=ArraySize(apexDealClockSpans);
   if(n>0&&apexDealClockSpans[n-1].offset==offset&&from<=apexDealClockSpans[n-1].through+APEX_DEALS_LOOKBACK_SEC
      &&through>=apexDealClockSpans[n-1].through)
   {
      apexDealClockSpans[n-1].through=through;
      return;
   }
   if(ArrayResize(apexDealClockSpans,n+1,32)!=n+1)return;
   apexDealClockSpans[n].from=from;
   apexDealClockSpans[n].through=through;
   apexDealClockSpans[n].offset=offset;
}

bool ApexDealAppend(const string line)
{
   if(apexDealSpool=="")return false;
   const int h=FileOpen(apexDealSpool,FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ,0,CP_UTF8);
   if(h==INVALID_HANDLE)return false;
   const bool seek=FileSeek(h,0,SEEK_END);
   const uint wrote=seek?FileWrite(h,line):0;
   FileFlush(h);
   FileClose(h);
   return wrote>0;
}

bool ApexDealScopeReady(const long magic)
{
   if((bool)MQLInfoInteger(MQL_TESTER)||magic<=0)return false;
   const long account=AccountInfoInteger(ACCOUNT_LOGIN);
   const string server=AccountInfoString(ACCOUNT_SERVER);
   if(account<=0||server==""||_Symbol=="")return false;
   const string scope=server+"\n"+IntegerToString(account)+"\n"+_Symbol+"\n"+IntegerToString(magic);
   if(apexDealSpool!=""&&apexDealScope==scope)return true;
   uchar raw[],empty[],digest[];
   const int bytes=StringToCharArray(scope,raw,0,WHOLE_ARRAY,CP_UTF8);
   if(bytes<=1)return false;
   ArrayResize(raw,bytes-1);
   if(CryptEncode(CRYPT_HASH_SHA256,raw,empty,digest)!=32)return false;
   string id="";
   for(int i=0;i<32;i++)id+=StringFormat("%02X",digest[i]);
   const string spool="apex-native-deals\\"+id+".log";
   const int h=FileOpen(spool,FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_SHARE_READ,0,CP_UTF8);
   if(h==INVALID_HANDLE)return false;
   ArrayResize(apexDealStored,0);ArrayResize(apexDealClockSpans,0);
   apexDealClockWrite=0;apexDealScanAt=0;apexDealHistoryDeferred=false;
   while(!FileIsEnding(h))
   {
      const string line=FileReadString(h);
      const int split=StringFind(line,"|",2);
      ulong ticket=0;
      if(StringFind(line,"D|")==0&&split>2&&ApexDealParseId(StringSubstr(line,2,split-2),ticket))
         ApexDealRemember(ticket,StringSubstr(line,split+1));
      else if(StringFind(line,"A|")==0&&ApexDealParseId(StringSubstr(line,2),ticket))
      {
         const int at=ApexDealFind(ticket);
         if(at>=0)apexDealStored[at].acknowledged=true;
      }
      else if(StringFind(line,"C|")==0)
      {
         string parts[];
         if(StringSplit(line,'|',parts)==4)
            ApexDealClockRemember(StringToInteger(parts[1]),StringToInteger(parts[2]),StringToInteger(parts[3]));
      }
   }
   FileClose(h);
   apexDealSpool=spool;apexDealScope=scope;
   return true;
}

bool ApexDealObserveClock()
{
   if(!(bool)TerminalInfoInteger(TERMINAL_CONNECTED))return false;
   const long broker=(long)TimeTradeServer(),utc=(long)TimeGMT();
   if(broker<=0||utc<=0)return false;
   const long offset=(long)MathRound((broker-utc)/60.0)*60;
   if(MathAbs((double)offset)>14*3600||MathAbs((double)(broker-utc-offset))>3)return false;
   long lower=broker-10;
   const int n=ArraySize(apexDealClockSpans);
   if(n>0&&apexDealClockSpans[n-1].offset==offset&&broker>=apexDealClockSpans[n-1].through
      &&broker-apexDealClockSpans[n-1].through<=APEX_DEALS_LOOKBACK_SEC)
      lower=apexDealClockSpans[n-1].from;
   if(apexDealClockWrite==0||broker-apexDealClockWrite>=APEX_DEALS_CLOCK_JOURNAL_SEC||
      n==0||apexDealClockSpans[n-1].offset!=offset||broker<apexDealClockWrite)
   {
      if(!ApexDealAppend("C|"+IntegerToString(lower)+"|"+IntegerToString(broker)+"|"+IntegerToString(offset)))
         return false;
      apexDealClockWrite=broker;
   }
   ApexDealClockRemember(lower,broker,offset);
   return true;
}

bool ApexDealUtc(const long brokerMs,long &utcMs)
{
   const long broker=brokerMs/1000;
   for(int i=ArraySize(apexDealClockSpans)-1;i>=0;i--)
   {
      if(broker<apexDealClockSpans[i].from||broker>apexDealClockSpans[i].through+2)continue;
      utcMs=brokerMs-apexDealClockSpans[i].offset*1000;
      // On a backward offset transition the two recorded server-clock
      // spans can overlap; refuse historical times that admit two UTCs.
      for(int j=i-1;j>=0;j--)
         if(broker>=apexDealClockSpans[j].from&&broker<=apexDealClockSpans[j].through&&
            apexDealClockSpans[j].offset!=apexDealClockSpans[i].offset)return false;
      return utcMs>0;
   }
   return false;
}

bool ApexDealPositionResult(const ulong position,const ulong ticket,const long eventTime,const long magic,
                           const bool closed,bool &buy,double &remaining,bool &hasRemaining,string &certificate,bool &initialOpening)
{
   initialOpening=false;
   certificate="";
   hasRemaining=false;
   remaining=0;
   if(position==0||!HistorySelectByPosition(position))return false;
   const int total=HistoryDealsTotal();
   ulong first=0;
   long firstTime=LONG_MAX;
   bool sawTarget=false,goodVolume=true,fullHistory=true;
   bool readableOpeningHistory=true,ambiguousOpeningTime=false;
   ulong ids[128];
   long times[128];
   int count=0;
   for(int i=0;i<total;i++)
   {
      const ulong id=HistoryDealGetTicket(i);
      if(id==0){fullHistory=false;readableOpeningHistory=false;continue;}
      long dealType=0;
      if(!HistoryDealGetInteger(id,DEAL_TYPE,dealType)){readableOpeningHistory=false;fullHistory=false;continue;}
      const ENUM_DEAL_TYPE type=(ENUM_DEAL_TYPE)dealType;
      if(type!=DEAL_TYPE_BUY&&type!=DEAL_TYPE_SELL)continue;
      const long msc=HistoryDealGetInteger(id,DEAL_TIME_MSC);
      string dealSymbol;
      const bool matchingSymbol=HistoryDealGetString(id,DEAL_SYMBOL,dealSymbol)&&dealSymbol==_Symbol;
      if(!matchingSymbol||msc<=0)readableOpeningHistory=false;
      if(!closed&&id!=ticket&&msc==eventTime)
      {
         long sameTimeOrder=0;
         if(!HistoryDealGetInteger(id,DEAL_ORDER,sameTimeOrder)||(ulong)sameTimeOrder==position)
            ambiguousOpeningTime=true;
      }
      if(msc<=0||msc>eventTime||(msc==eventTime&&id>ticket)||
         !matchingSymbol){fullHistory=false;continue;}
      if(closed&&count<128)
      {
         int slot=count++;
         while(slot>0&&(times[slot-1]>msc||(times[slot-1]==msc&&ids[slot-1]>id)))
         {
            times[slot]=times[slot-1];
            ids[slot]=ids[slot-1];
            slot--;
         }
         times[slot]=msc;
         ids[slot]=id;
      }
      else if(closed)fullHistory=false;
      if(msc<firstTime||(msc==firstTime&&(first==0||id<first))){first=id;firstTime=msc;}
      if(id==ticket)sawTarget=true;
      const ENUM_DEAL_ENTRY entry=(ENUM_DEAL_ENTRY)HistoryDealGetInteger(id,DEAL_ENTRY);
      const double amount=HistoryDealGetDouble(id,DEAL_VOLUME);
      if(!MathIsValidNumber(amount)||amount<=0)goodVolume=false;
      else if(entry==DEAL_ENTRY_IN)remaining+=amount;
      else if(entry==DEAL_ENTRY_OUT||entry==DEAL_ENTRY_OUT_BY)remaining-=amount;
      else goodVolume=false;
   }
   // Explicit positional ownership permits reporting broker stop-out or manual
   // closes whose close-side deal does not carry the original Apex magic.
   if(!sawTarget||first==0||HistoryDealGetInteger(first,DEAL_ENTRY)!=DEAL_ENTRY_IN||
      HistoryDealGetInteger(first,DEAL_MAGIC)!=magic)return false;
   buy=HistoryDealGetInteger(first,DEAL_TYPE)==DEAL_TYPE_BUY;
   // MQL5 stable POSITION_IDENTIFIER (here DEAL_POSITION_ID) corresponds to
   // the initiating order ticket, not the possibly replaced POSITION_TICKET.
   // Multiple fills can share the original order: require earliest owned IN.
   long openingOrder=0;
   if(!closed&&first==ticket&&readableOpeningHistory&&!ambiguousOpeningTime&&
      HistoryDealGetInteger(ticket,DEAL_ORDER,openingOrder)&&(ulong)openingOrder==position)
      initialOpening=true;
   if(closed&&goodVolume&&remaining>=-1e-7)
   {
      remaining=NormalizeDouble(MathMax(0.0,remaining),8);
      hasRemaining=true;
      if(remaining==0.0&&fullHistory&&count>=2&&ids[count-1]==ticket)
      {
         certificate="[";
         for(int j=0;j<count;j++)
            certificate+=(j==0?"":",")+ApexDealQuote(StringFormat("%I64u",ids[j]));
         certificate+="]";
      }
   }
   return true;
}

bool ApexDealStoreOne(const ulong ticket,const long magic)
{
   if(ticket==0||ApexDealFind(ticket)>=0||!HistoryDealSelect(ticket))return true;
   const string symbol=HistoryDealGetString(ticket,DEAL_SYMBOL);
   if(symbol!=_Symbol)return true;
   const ENUM_DEAL_TYPE type=(ENUM_DEAL_TYPE)HistoryDealGetInteger(ticket,DEAL_TYPE);
   const ENUM_DEAL_ENTRY entry=(ENUM_DEAL_ENTRY)HistoryDealGetInteger(ticket,DEAL_ENTRY);
   if(type!=DEAL_TYPE_BUY&&type!=DEAL_TYPE_SELL)return true;
   const bool closed=entry==DEAL_ENTRY_OUT||entry==DEAL_ENTRY_OUT_BY;
   if(entry!=DEAL_ENTRY_IN&&!closed)return true;
   if(!closed&&HistoryDealGetInteger(ticket,DEAL_MAGIC)!=magic)return true;
   const ulong position=(ulong)HistoryDealGetInteger(ticket,DEAL_POSITION_ID);
   const long brokerMs=HistoryDealGetInteger(ticket,DEAL_TIME_MSC);
   long utcMs=0;
   if(brokerMs<=0||!ApexDealUtc(brokerMs,utcMs))return true; // Never label an unverified historical time UTC.
   const double price=HistoryDealGetDouble(ticket,DEAL_PRICE),volume=HistoryDealGetDouble(ticket,DEAL_VOLUME);
   const double profit=HistoryDealGetDouble(ticket,DEAL_PROFIT),commission=HistoryDealGetDouble(ticket,DEAL_COMMISSION);
   const double swap=HistoryDealGetDouble(ticket,DEAL_SWAP),fee=HistoryDealGetDouble(ticket,DEAL_FEE);
   if(!MathIsValidNumber(price)||price<=0||!MathIsValidNumber(volume)||volume<=0||
      !MathIsValidNumber(profit)||!MathIsValidNumber(commission)||!MathIsValidNumber(swap)||!MathIsValidNumber(fee))return true;
   bool buy=type==DEAL_TYPE_BUY,hasRemaining=false;
   double remaining=0;
   string certificate;
   bool initialOpening=false;
   if(!ApexDealPositionResult(position,ticket,brokerMs,magic,closed,buy,remaining,hasRemaining,certificate,initialOpening))return true;
   const string id=StringFormat("%I64u",ticket);
   string json="{\"dealId\":"+ApexDealQuote(id)+",\"positionId\":"+ApexDealQuote(StringFormat("%I64u",position));
   json+=",\"symbol\":"+ApexDealQuote(symbol)+",\"magic\":"+ApexDealQuote(IntegerToString(magic));
   json+=",\"entry\":"+ApexDealQuote(closed?"CLOSE":"OPEN")+",\"side\":"+ApexDealQuote(buy?"BUY":"SELL");
   json+=",\"occurredAtMs\":"+IntegerToString(utcMs)+",\"price\":"+DoubleToString(price,8)+",\"volume\":"+DoubleToString(volume,8);
   json+=",\"profit\":"+DoubleToString(profit,8)+",\"commission\":"+DoubleToString(commission,8)+",\"swap\":"+DoubleToString(swap,8)+",\"fee\":"+DoubleToString(fee,8);
   if(hasRemaining)json+=",\"remainingPositionVolume\":"+DoubleToString(remaining,8);
   string currency=AccountInfoString(ACCOUNT_CURRENCY);
   StringToUpper(currency);
   bool validCurrency=StringLen(currency)>=3&&StringLen(currency)<=12;
   for(int k=0;k<StringLen(currency)&&validCurrency;k++)
   {
      const ushort c=StringGetCharacter(currency,k);
      if(!((c>=65&&c<=90)||(c>=48&&c<=57)))validCurrency=false;
   }
   if(validCurrency)json+=",\"accountCurrency\":"+ApexDealQuote(currency);
   if(certificate!="")json+=",\"positionDealIds\":"+certificate;
   if(initialOpening)
   {
      json+=",\"initialPositionDealId\":"+ApexDealQuote(id);
      json+=",\"initialPositionOrderId\":"+ApexDealQuote(StringFormat("%I64u",position));
   }
   json+="}";
   if(!ApexDealAppend("D|"+id+"|"+json))return false;
   ApexDealRemember(ticket,json);
   return true;
}

void ApexDealsCapture(const ulong ticket,const long expectedMagic)
{
   if(!ApexDealScopeReady(expectedMagic)||!ApexDealObserveClock())return;
   if(!ApexDealStoreOne(ticket,expectedMagic))Print("APEX_NATIVE_DEAL_RECEIPT_RETRY");
   apexDealScanAt=0;
}

void ApexDealRecover(const long magic)
{
   const int spans=ArraySize(apexDealClockSpans);
   if(spans==0)return;
   const long now=(long)TimeTradeServer();
   if(now<=0)return;
   // Do not advance a server cursor past missing broker history. Re-scan a
   // bounded, verified-time range after restart and dedupe by exact ticket.
   const long oldest=(long)MathMax((double)(now-APEX_DEALS_LOOKBACK_SEC),(double)apexDealClockSpans[0].from);
   if(!HistorySelect((datetime)oldest,(datetime)(now+3)))return;
   const int total=HistoryDealsTotal();
   if(total>20000)
   {
      if(!apexDealHistoryDeferred)Print("APEX_NATIVE_DEAL_RECOVERY_HISTORY_TOO_LARGE");
      apexDealHistoryDeferred=true;
      return;
   }
   apexDealHistoryDeferred=false;
   ulong tickets[];
   if(ArrayResize(tickets,total)!=total)return;
   for(int i=0;i<total;i++)tickets[i]=HistoryDealGetTicket(i);
   // Per-call I/O stays bounded; already stored tickets don't spend the cap.
   int added=0, inspected=0;
   static int resumeAt=0;
   if(resumeAt<0||resumeAt>=total)resumeAt=0;
   for(int i=resumeAt;i<total&&added<40&&inspected<200;i++,inspected++)
   {
      resumeAt=i+1;
      const int before=ArraySize(apexDealStored);
      if(!ApexDealStoreOne(tickets[i],magic)){resumeAt=i;break;}
      if(ArraySize(apexDealStored)>before)added++;
   }
   if(resumeAt>=total)resumeAt=0;
}

string ApexDealsWire(const long expectedMagic)
{
   if(!ApexDealScopeReady(expectedMagic))return "[]";
   if(ApexDealObserveClock())
   {
      const ulong now=GetTickCount64();
      if(apexDealScanAt==0||now-apexDealScanAt>=10000)
      {
         apexDealScanAt=now;
         ApexDealRecover(expectedMagic);
      }
   }
   string payload="[";
   int pending=0;
   for(int i=0;i<ArraySize(apexDealStored)&&pending<APEX_DEALS_BATCH;i++)
   {
      if(apexDealStored[i].acknowledged)continue;
      if(pending++>0)payload+=",";
      payload+=apexDealStored[i].json;
   }
   return payload+"]";
}

void ApexDealsAcknowledge(const string headers,const long expectedMagic)
{
   if(!ApexDealScopeReady(expectedMagic))return;
   string lines[];
   const int n=StringSplit(headers,'\n',lines);
   for(int i=0;i<n;i++)
   {
      const int colon=StringFind(lines[i],":");
      if(colon<1)continue;
      string field=StringSubstr(lines[i],0,colon);StringToLower(field);
      if(field!="x-apex-deal-ack")continue;
      string values[];
      const int count=StringSplit(StringSubstr(lines[i],colon+1),',',values);
      if(count<1||count>APEX_DEALS_BATCH)return;
      for(int j=0;j<count;j++)
      {
         StringTrimLeft(values[j]);StringTrimRight(values[j]);
         ulong ticket=0;
         if(!ApexDealParseId(values[j],ticket))continue;
         const int k=ApexDealFind(ticket);
         if(k>=0&&!apexDealStored[k].acknowledged&&ApexDealAppend("A|"+values[j]))
            apexDealStored[k].acknowledged=true;
      }
      return;
   }
}

#endif
