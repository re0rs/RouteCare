// Seven legs leave room for geocoding and time-dependent comparisons in one planning turn.
export const maxWaypoints=6;
export const waypointKey=index=>'via'+index;
export const isWaypoint=key=>/^via\d+$/.test(key);
export const travelModes=['car','bus','ride','walk','auto'];
export const travelLabels={car:'驾车',bus:'公共交通',ride:'骑行',walk:'步行',auto:'按需求决定'};
export const legColors=['#155eef','#00877b','#7744ce','#b54e13','#0a6997','#9d3770','#3f65b5'];
