import {distance, point, read, save} from './model.js';

// Each watch belongs to one trip and one continuous foreground segment.
export class BrowserRecorder {
  constructor(onChange) {
    this.onChange = onChange;
    this.trip = null;
    this.watch = null;
    this.generation = 0;
    this.status = '';
    this.segment = null;
  }

  start(trip) {
    if (!navigator.geolocation || !window.isSecureContext) {
      throw Error('请使用支持定位的浏览器，通过 HTTPS 打开路克。');
    }
    if (this.trip && this.trip !== trip) throw Error('请先结束正在记录的行程。');
    this.trip = trip;
    this.stopWatch();
    if (document.hidden) {
      this.status = '网页在后台，等待返回';
      this.onChange();
      return;
    }
    this.status = '等待定位';
    const token = this.generation;
    try {
      this.watch = navigator.geolocation.watchPosition(position => {
        if (token !== this.generation) return;
        const {longitude: lng, latitude: lat, accuracy} = position.coords;
        const time = position.timestamp;
        if (!point({lng, lat}) || !Number.isFinite(time)) return;
        if (!Number.isFinite(accuracy) || accuracy > 100) {
          this.status = '定位精度不足，等待更准的位置';
          this.onChange();
          return;
        }
        const data = read('track.' + trip, null) || {format:'routecare-track-1', trip, km:0, points:[]};
        const last = data.points.at(-1);
        if (last && time <= last[1]) return;
        if (this.segment === null || (last && time - last[1] > 90000)) this.segment = time;
        if (last && last[0] === this.segment) {
          data.km += distance({lng:last[2], lat:last[3]}, {lng, lat}) / 1000;
        }
        data.points.push([this.segment, time, lng, lat]);
        try { save('track.' + trip, data); }
        catch { this.end('本机存储失败，已停止记录'); return; }
        this.status = '正在记录';
        this.onChange(data);
      }, error => {
        if (token !== this.generation) return;
        this.segment = null;
        if (error.code === 1) this.end('未获得定位权限，可在浏览器设置中允许位置访问');
        else { this.status = '定位暂时中断，等待恢复'; this.onChange(); }
      }, {enableHighAccuracy:true, maximumAge:0, timeout:20000});
    } catch {
      this.end('无法开启定位，请检查浏览器权限');
      return;
    }
    this.onChange();
  }

  stopWatch() {
    this.generation++;
    if (this.watch !== null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
    this.segment = null;
  }

  pause(status = '已暂停') {
    this.stopWatch();
    this.status = status;
    this.onChange();
  }

  end(status = '已结束') {
    this.trip = null;
    this.pause(status);
  }
}
