//+------------------------------------------------------------------+
//| ApexExportNewsCalendar.mq5                                        |
//| Script for a normal chart in a demo or live terminal (the MT5     |
//| economic calendar is not available in the Strategy Tester).       |
//| Exports USD calendar events of medium and high importance to      |
//| Common\Files\ApexShadow\news.csv for research/shadow/analyze.py.  |
//+------------------------------------------------------------------+
#property script_show_inputs
#property description "Exports USD medium/high-importance calendar events (UTC) for the Apex V4 Shadow analyzer"

enum ENUM_SERVER_DST { SERVER_DST_NONE=0, SERVER_DST_EU=1, SERVER_DST_US=2 };

input datetime        InpFrom = D'2026.05.01';         // From (server date)
input datetime        InpTo   = D'2026.12.31';         // To (server date)
input ENUM_SERVER_DST InpServerDst = SERVER_DST_NONE;  // Server clock DST rule (NONE for UTC servers such as Exness)
input string          InpFile = "ApexShadow\\news.csv"; // Output in Common\Files

datetime NthSunday(const int year,const int month,const int n)
{
   MqlDateTime t={};t.year=year;t.mon=month;t.day=1;
   datetime first=StructToTime(t);
   MqlDateTime f;TimeToStruct(first,f);
   int offset=(7-f.day_of_week)%7;
   return first+(offset+7*(n-1))*86400;
}
datetime LastSunday(const int year,const int month)
{
   MqlDateTime t={};t.year=year;t.mon=month+1;t.day=1;
   if(t.mon>12){t.mon=1;t.year++;}
   datetime next=StructToTime(t)-86400;
   MqlDateTime l;TimeToStruct(next,l);
   return next-l.day_of_week*86400;
}
// UTC instant ranges of daylight saving time.
bool EuDst(const datetime utc)
{
   MqlDateTime t;TimeToStruct(utc,t);
   return utc>=LastSunday(t.year,3)+3600&&utc<LastSunday(t.year,10)+3600;
}
bool UsDst(const datetime utc)
{
   MqlDateTime t;TimeToStruct(utc,t);
   // 02:00 local: 07:00 UTC in March (EST), 06:00 UTC in November (EDT).
   return utc>=NthSunday(t.year,3,2)+7*3600&&utc<NthSunday(t.year,11,1)+6*3600;
}
string Iso(const datetime t){return TimeToString(t,TIME_DATE|TIME_SECONDS);}
string Clean(string s){StringReplace(s,",",";");StringReplace(s,"\"","'");StringReplace(s,"\n"," ");return s;}

void OnStart()
{
   if(MQLInfoInteger(MQL_TESTER)){Print("Run this script on a normal chart, not in the Strategy Tester");return;}
   // Current server offset; with a DST rule, the standard (winter) offset is derived from it.
   long nowOffset=(long)MathRound((double)(TimeTradeServer()-TimeGMT())/60.0)*60;
   datetime nowUtc=TimeGMT();
   long standardOffset=nowOffset;
   if(InpServerDst==SERVER_DST_EU&&EuDst(nowUtc))standardOffset-=3600;
   if(InpServerDst==SERVER_DST_US&&UsDst(nowUtc))standardOffset-=3600;
   MqlCalendarValue values[];
   int n=CalendarValueHistory(values,InpFrom,InpTo,NULL,"USD");
   if(n<=0){Print("No calendar values returned, error=",GetLastError());return;}
   int h=FileOpen(InpFile,FILE_COMMON|FILE_WRITE|FILE_TXT|FILE_ANSI);
   if(h==INVALID_HANDLE){Print("Cannot open Common\\Files\\",InpFile," error=",GetLastError());return;}
   FileWriteString(h,"time_utc,currency,importance,event,time_server\r\n");
   int written=0,nfpOk=0,nfpBad=0;
   for(int i=0;i<n;i++)
   {
      MqlCalendarEvent ev;
      if(!CalendarEventById(values[i].event_id,ev))continue;
      if(ev.importance!=CALENDAR_IMPORTANCE_MODERATE&&ev.importance!=CALENDAR_IMPORTANCE_HIGH)continue;
      datetime server=values[i].time;
      datetime utc=(datetime)(server-standardOffset);
      if(InpServerDst==SERVER_DST_EU&&EuDst(utc-3600))utc-=3600;
      if(InpServerDst==SERVER_DST_US&&UsDst(utc-3600))utc-=3600;
      string name=Clean(ev.name);
      FileWriteString(h,StringFormat("%s,USD,%s,%s,%s\r\n",Iso(utc),ev.importance==CALENDAR_IMPORTANCE_HIGH?"HIGH":"MEDIUM",name,Iso(server)));
      written++;
      // Verification: US Nonfarm Payrolls are released at 08:30 New York time.
      if(StringFind(name,"Nonfarm Payrolls")>=0)
      {
         MqlDateTime u;TimeToStruct(utc,u);
         int expectedHour=UsDst(utc)?12:13;
         if(u.hour==expectedHour&&u.min==30)nfpOk++;
         else {nfpBad++;Print("UTC CHECK FAILED: ",name," server ",Iso(server)," -> UTC ",Iso(utc)," expected ",expectedHour,":30 UTC");}
      }
   }
   FileClose(h);
   PrintFormat("Exported %d USD events to Common\\Files\\%s | server offset now %+d min | NFP UTC check: %d ok, %d failed",
               written,InpFile,(int)(nowOffset/60),nfpOk,nfpBad);
   if(nfpOk==0&&nfpBad==0)Print("No Nonfarm Payrolls release in range: widen the range to verify the UTC conversion");
   if(nfpBad>0)Print("Fix InpServerDst (the broker's server clock DST rule) and export again");
}
