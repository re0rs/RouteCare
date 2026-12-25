package cn.routecare.app;
import android.app.*;
import android.os.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.database.*;
import android.database.sqlite.*;
import android.location.*;
import android.net.Uri;
import android.widget.*;
import android.view.*;
import org.json.*;
import java.io.*;
import java.util.*;

public class Main extends Activity {
    LinearLayout panel;TextView status;Button record;SQLiteDatabase db;String trip,title;JSONArray stops;Handler handler=new Handler();
    void label(String s,int size){TextView v=new TextView(this);v.setText(s);v.setTextSize(size);v.setPadding(0,12,0,12);panel.addView(v);}
    Button button(String s,View.OnClickListener a){Button b=new Button(this);b.setText(s);b.setOnClickListener(a);panel.addView(b);return b;}
    void message(String s){Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
    public void onCreate(Bundle state){super.onCreate(state);db=Recorder.database(this);load(getIntent());}
    protected void onNewIntent(Intent i){super.onNewIntent(i);load(i);}
    void load(Intent i){
        SharedPreferences prefs=getSharedPreferences("trip",0);trip=prefs.getString("id","local");title=prefs.getString("title","我的行程");
        try{stops=new JSONArray(prefs.getString("stops","[]"));Uri u=i.getData();
            if(u!=null && "record".equals(u.getHost())){
                if(Recorder.active){message("请先结束当前记录，再导入行程");}
                else {JSONObject j=new JSONObject(u.getQueryParameter("data"));JSONArray a=j.getJSONArray("stops");String next=j.getString("id");if(a.length()>200||next.length()>100)throw new Exception();trip=next;title=j.getString("title");stops=a;prefs.edit().putString("id",trip).putString("title",title).putString("stops",a.toString()).apply();}
            }
        }catch(Exception e){message("行程导入失败");}
        ScrollView scroll=new ScrollView(this);panel=new LinearLayout(this);panel.setOrientation(1);panel.setPadding(32,64,32,48);scroll.addView(panel);setContentView(scroll);
        label("RouteCare  路克",16);label(title,26);status=new TextView(this);panel.addView(status);
        record=button("开始连续记录",v->{if(Recorder.active){stopService(new Intent(this,Recorder.class));}else start();});
        button("结束并导出轨迹",v->{stopService(new Intent(this,Recorder.class));Intent out=new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json").putExtra(Intent.EXTRA_TITLE,"RouteCare-track.json");startActivityForResult(out,2);});
        button("删除本行程的轨迹",v->{if(Recorder.active){message("请先暂停记录");return;}new AlertDialog.Builder(this).setMessage("删除本机保存的这趟行程的全部定位点？").setNegativeButton("取消",null).setPositiveButton("删除",(d,w)->db.delete("samples","trip=?",new String[]{trip})).show();});
        label("行程节点",18);
        for(int n=0;n<stops.length();n++){JSONObject stop=stops.optJSONObject(n);if(stop==null)continue;button("导航 · "+stop.optString("name"),v->{Uri uri=Uri.parse(stop.optString("url"));if("https".equals(uri.getScheme())&&"uri.amap.com".equals(uri.getHost()))try{startActivity(new Intent(Intent.ACTION_VIEW,uri));}catch(Exception e){message("没有可用的导航应用");}});}
    }
    void start(){if(checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED){requestPermissions(new String[]{android.Manifest.permission.ACCESS_COARSE_LOCATION,android.Manifest.permission.ACCESS_FINE_LOCATION},1);return;}
        if(!getSystemService(LocationManager.class).isProviderEnabled(LocationManager.GPS_PROVIDER)){message("请先开启系统定位");return;}
        startForegroundService(new Intent(this,Recorder.class).putExtra("trip",trip));}
    public void onRequestPermissionsResult(int r,String[] p,int[] results){super.onRequestPermissionsResult(r,p,results);if(r==1&&checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED)start();else message("连续记录需要精确位置权限");}
    Runnable update=new Runnable(){public void run(){try(Cursor c=db.rawQuery("SELECT count(*),max(t) FROM samples WHERE trip=?",new String[]{trip})){c.moveToFirst();status.setText((Recorder.active?"记录中":"已停止")+" · "+c.getLong(0)+" 个定位点"+(c.isNull(1)?"":"\n最近定位 "+new Date(c.getLong(1)).toLocaleString()));record.setText(Recorder.active?"暂停记录":"开始 / 继续记录");}handler.postDelayed(this,1500);}};
    protected void onResume(){super.onResume();handler.post(update);}
    protected void onPause(){handler.removeCallbacks(update);super.onPause();}
    protected void onDestroy(){db.close();super.onDestroy();}
    protected void onActivityResult(int r,int code,Intent data){super.onActivityResult(r,code,data);if(r!=2||code!=RESULT_OK||data==null)return;
        try(Cursor c=db.rawQuery("SELECT segment,t,lon,lat FROM samples WHERE trip=? ORDER BY t",new String[]{trip});Writer w=new OutputStreamWriter(getContentResolver().openOutputStream(data.getData()),"UTF-8")){
            w.write("{\"format\":\"routecare-track-1\",\"trip\":"+JSONObject.quote(trip)+",\"points\":[");boolean first=true;while(c.moveToNext()){if(!first)w.write(",");first=false;w.write("["+c.getLong(0)+","+c.getLong(1)+","+c.getDouble(2)+","+c.getDouble(3)+"]");}w.write("]}");message("已导出，可回网页导入查看");
        }catch(Exception e){message("导出失败，请重试");}}
}
