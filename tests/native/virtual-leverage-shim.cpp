#include <algorithm>
#include <cassert>
#include <cmath>
#include <cctype>
#include <iostream>
#include <string>
#include <vector>
using string=std::string;
enum Property {ACCOUNT_CURRENCY,ACCOUNT_SERVER,ACCOUNT_EQUITY,ACCOUNT_MARGIN_FREE,SYMBOL_CURRENCY_PROFIT,SYMBOL_TRADE_CONTRACT_SIZE,SYMBOL_VOLUME_MIN,POSITION_SYMBOL,POSITION_VOLUME,POSITION_TYPE,ORDER_SYMBOL,ORDER_VOLUME_CURRENT,ORDER_PRICE_OPEN,ORDER_TYPE};
enum ENUM_ORDER_TYPE {ORDER_TYPE_BUY,ORDER_TYPE_SELL};
constexpr int POSITION_TYPE_BUY=0;
struct MqlTick {double ask,bid;};
struct Exposure {string symbol;double volume,price;int side=0;};
string _Symbol="XAUUSD+",currency="UST",server="Bybit-Live-4",profitCurrency="USD";
double equity=201.36,freeMargin=201.36,ask=3667.24,contract=100,minLot=.01;
bool quoteOK=true,marginOK=true;
std::vector<Exposure> positions,orders;
int pIndex=0,oIndex=0;
void StringToUpper(string& s){for(char& c:s)c=std::toupper(static_cast<unsigned char>(c));}
int StringFind(const string& s,const string& prefix){auto pos=s.find(prefix);return pos==string::npos?-1:static_cast<int>(pos);}
string AccountInfoString(Property p){return p==ACCOUNT_CURRENCY?currency:server;}
double AccountInfoDouble(Property p){return p==ACCOUNT_EQUITY?equity:freeMargin;}
string SymbolInfoString(const string& symbol,Property){return symbol=="EURUSD"?"USD":profitCurrency;}
double SymbolInfoDouble(const string&,Property p){return p==SYMBOL_VOLUME_MIN?minLot:contract;}
bool SymbolInfoTick(const string& symbol,MqlTick& q){q=symbol=="EURUSD"?MqlTick{1.1,1.09}:MqlTick{ask,ask-.1};return quoteOK;}
bool MathIsValidNumber(double d){return std::isfinite(d);}
double MathMax(double a,double b){return std::max(a,b);}
double MathMin(double a,double b){return std::min(a,b);}
int PositionsTotal(){return positions.size();}
int OrdersTotal(){return orders.size();}
int PositionGetTicket(int i){pIndex=i;return i+1;}
int OrderGetTicket(int i){oIndex=i;return i+1;}
string PositionGetString(Property){return positions[pIndex].symbol;}
double PositionGetDouble(Property){return positions[pIndex].volume;}
int PositionGetInteger(Property){return positions[pIndex].side;}
string OrderGetString(Property){return orders[oIndex].symbol;}
double OrderGetDouble(Property p){return p==ORDER_VOLUME_CURRENT?orders[oIndex].volume:orders[oIndex].price;}
int OrderGetInteger(Property){return orders[oIndex].side;}
bool OrderCalcMargin(ENUM_ORDER_TYPE,const string&,double volume,double,double& margin){margin=volume*100;return marginOK;}
// EXACT_MQL_SIZING
int main(){
 assert(ApexSupportedAccountCurrency());
 server="Other";assert(!ApexSupportedAccountCurrency());server="Bybit-Live-4";
 assert(ApexVirtualGold(_Symbol));profitCurrency="UST";assert(ApexVirtualGold(_Symbol));
 profitCurrency="USD";assert(!ApexVirtualGold("EURUSD"));
 assert(ApexVirtualCeiling(ask,.1)==.1); // legacy broker-default path unchanged
 for(int leverage:{100,200,500}){
  apexVirtualLeverage=leverage;positions.clear();orders.clear();
  int expected=static_cast<int>(equity*leverage/(ask*contract*minLot));
  for(int i=0;i<expected;i++){
   assert(ApexVirtualCeiling(ask,.1)>=minLot);
   positions.push_back({_Symbol,minLot,ask,i%2});
  }
  assert(ApexVirtualCeiling(ask,.1)<minLot);
 }
 apexVirtualLeverage=200;positions.clear();orders={{_Symbol,.10,ask}};
 assert(ApexVirtualCeiling(ask,.1)<minLot); // reserved pending volume
 orders.clear();positions={{"EURUSD",2.0,1.1}};
 assert(ApexVirtualCeiling(ask,.1)<minLot); // other real margin
 marginOK=false;assert(ApexVirtualCeiling(ask,.1)==0);marginOK=true;
 positions.clear();freeMargin=0;assert(ApexVirtualCeiling(ask,.1)==0);freeMargin=equity;
 quoteOK=false;assert(ApexVirtualCeiling(ask,.1)==0);quoteOK=true;
 contract=0;assert(ApexVirtualCeiling(ask,.1)==0);contract=100;
 equity=10;assert(ApexVirtualCeiling(ask,.1)<minLot);
 std::cout<<"virtual margin checks passed\n";
}
