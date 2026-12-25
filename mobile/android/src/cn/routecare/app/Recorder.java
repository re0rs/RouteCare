package cn.routecare.app;
import android.app.*;
import android.content.*;
import android.database.sqlite.*;
import android.location.*;
import android.os.*;

public class Recorder extends Service implements LocationListener {
    static boolean active;
    LocationManager manager;
    SQLiteDatabase db;
    long segment;
    String trip;
    static SQLiteDatabase database(Context c) {
        SQLiteDatabase db=c.openOrCreateDatabase("routecare",0,null);
        db.execSQL("CREATE TABLE IF NOT EXISTS samples(trip TEXT, segment INTEGER, t INTEGER, lon REAL, lat REAL, accuracy REAL)");
        return db;
    }
    public int onStartCommand(Intent i,int flags,int id){
        if(active)return START_STICKY;
        trip=i==null?getSharedPreferences("tracking",0).getString("trip",null):i.getStringExtra("trip");
        if(trip==null){stopSelf();return START_NOT_STICKY;}
        NotificationManager nm=getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("tracking","行程定位",NotificationManager.IMPORTANCE_LOW));
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,Main.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE);
        startForeground(1,new Notification.Builder(this,"tracking").setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle("路克正在记录轨迹").setContentText("点击返回，可暂停或结束记录").setContentIntent(open).setOngoing(true).build());
        try{
            db=database(this); manager=getSystemService(LocationManager.class); segment=System.currentTimeMillis();
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER,3000,2,this);
            getSharedPreferences("tracking",0).edit().putString("trip",trip).commit();
            active=true;
        }catch(RuntimeException e){stopSelf();return START_NOT_STICKY;}
        return START_STICKY;
    }
    long last;
    public void onLocationChanged(Location l){
        if(!active||!l.hasAccuracy()||l.getAccuracy()>100||l.getTime()<=last)return;
        if(last>0 && l.getTime()-last>90000)segment=l.getTime();
        try{db.execSQL("INSERT INTO samples VALUES(?,?,?,?,?,?)",new Object[]{trip,segment,l.getTime(),l.getLongitude(),l.getLatitude(),l.getAccuracy()});last=l.getTime();}catch(SQLiteException e){stopSelf();}
    }
    public void onProviderDisabled(String provider){segment=System.currentTimeMillis();}
    public void onProviderEnabled(String provider){}
    public void onStatusChanged(String p,int s,Bundle b){}
    public IBinder onBind(Intent i){return null;}
    public void onDestroy(){getSharedPreferences("tracking",0).edit().clear().commit();active=false;if(manager!=null)manager.removeUpdates(this);if(db!=null)db.close();stopForeground(true);super.onDestroy();}
}
