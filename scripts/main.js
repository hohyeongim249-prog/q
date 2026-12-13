// ===== AFK Mode (잠수 모드) =====
// 클라이언트 전용 모드. HUD 오른쪽의 "AFK" 버튼 또는 F8 키로 켜고 끕니다.
// 켜면: FPS 제한 + 그래픽 옵션 최소화 + HUD/월드 렌더링 생략 + 마우스 자동 이동.
// 끄면: 원래 설정으로 복원.

// ---------- 설정 (필요하면 여기 값만 바꾸세요) ----------
const CFG = {
    fpsCap: 15,          // 잠수 중 FPS 상한. 20이면 싱글플레이 속도가 유지되는 최소치(60/20=3). 더 낮추면 싱글은 느려짐.
    lowGraphics: true,   // 이펙트/블룸/물 애니메이션/날씨 등 끄기
    hideHud: true,       // HUD(미니맵 등) 숨기기
    hideWorld: false,    // true: 카메라를 맵 밖으로 빼서 유닛/건물 그리기 생략 / false: 켠 순간의 화면 위치 유지
    zoomIn: false,        // (화면 위치 유지일 때) 최대로 확대해서 그릴 양을 줄임
    cameraDrift: 1,      // 시점이 움직이는 것으로 보이게 흔드는 반경(px). 0이면 완전 고정
    moveMouse: true,     // PC: 마우스 커서를 실제로 움직임 (모바일은 자동으로 무시됨)
    mouseRadius: 1,     // 커서 움직임 반경(px)
    mouseInterval: 1000,  // 커서 이동 간격(ms)
    toggleKey: "f8",     // PC 단축키
     buttonTop: 10,      // 위쪽 여백. 키우면 아래로 이동 (노치/상태바 영역 + 약간)
    buttonRight: 160     // 오른쪽 여백. 키우면 왼쪽으로, 줄이면 오른쪽(미니맵 쪽)으로 이동
};

const KeyCodeEnum = Packages.arc.input.KeyCode;
const BOOL_SETTINGS = [
    "effects", "bloom", "animatedwater", "animatedshields", "showweather",
    "smoothcamera", "indicators", "blockstatus", "destroyedblocks"
];

var on = false;
var startMs = 0;
var saved = {};
var uiReady = false;
var hudWas = true;
var camX = 0, camY = 0;   // 켠 순간의 화면 위치
var scaleWas = null;      // 켜기 전 확대 배율
var robot;          // undefined = 아직 안 만듦, null = 사용 불가
var anchor = null;  // 커서 움직임의 중심
var lastSet = null; // 마지막으로 우리가 커서를 둔 위치
var lastMouse = 0;
var angle = 0;

function putBool(k, v){ Core.settings.put(k, Packages.java.lang.Boolean.valueOf(v)); }
// 주의: Integer.valueOf()는 Rhino가 JS 숫자(Double)로 바꿔버려서 Settings.put이 거부함.
// new 로 만들면 Java Integer 객체가 그대로 전달됨.
function putInt(k, v){ Core.settings.put(k, new Packages.java.lang.Integer(Math.round(v))); }

// 크래시/강제종료로 복원 못 한 경우를 대비해 원래 값을 설정에 같이 기록해 둠
function persistSaved(){
    try{ Core.settings.put("afk-saved", JSON.stringify(saved)); }catch(e){}
}
function restoreFromDisk(){
    try{
        if(!Core.settings.has("afk-saved")) return;
        var old = JSON.parse(Core.settings.getString("afk-saved", "{}"));
        saved = old;
        BOOL_SETTINGS.forEach(k => restoreSetting(k, "bool"));
        restoreSetting("fpscap", "int");
        saved = {};
        Core.settings.remove("afk-saved");
    }catch(e){
        Log.err("[afk-mode] restoreFromDisk failed: " + e);
    }
}

function restoreSetting(k, type){
    if(!(k in saved)) return;
    if(saved[k] === null) Core.settings.remove(k);
    else if(type == "int") putInt(k, saved[k]);
    else putBool(k, saved[k]);
}

function getRobot(){
    if(robot !== undefined) return robot;
    try{
        if(Vars.mobile || Vars.headless) throw "no robot";
        robot = new Packages.java.awt.Robot();
    }catch(e){
        robot = null;
    }
    return robot;
}

// 캠페인 여부 (메서드 이름이 버전마다 다를 수 있어 rules.sector로 직접 확인)
function isCampaignNow(){
    try{ return Vars.state.rules.sector != null; }catch(e){}
    try{ return Vars.state.isCampaign(); }catch(e){}
    return false;
}

var btnTable = null;
var menuNow = true; // 시작 시점은 로비

// 버튼은 로비/캠페인에서 숨기고, 그 외 게임 중에만 표시
function refreshButton(){
    if(!btnTable) return;
    var show;
    try{
        show = !menuNow && !isCampaignNow();
    }catch(e){
        show = !menuNow;
    }
    btnTable.visible = show;
}

function pad(n){ return (n < 10 ? "0" : "") + n; }
function elapsed(){
    var s = Math.floor((Time.millis() - startMs) / 1000);
    return pad(Math.floor(s / 3600)) + ":" + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60);
}

function toast(text){
    try{ Vars.ui.hudfrag.showToast(text); }catch(e){}
}

function enable(){
    if(on || Vars.headless || !Vars.state.isGame() || isCampaignNow() || !uiReady) return;
    on = true;
    startMs = Time.millis();
    saved = {};

    // 1) 그래픽 최소화 + FPS 제한 (원래 값 저장)
    try{
        // 먼저 원래 값을 전부 읽어서 저장/기록한 뒤에 바꿈
        if(CFG.lowGraphics){
            BOOL_SETTINGS.forEach(k => {
                saved[k] = Core.settings.has(k) ? Core.settings.getBool(k, false) : null;
            });
        }
        saved["fpscap"] = Core.settings.has("fpscap") ? Core.settings.getInt("fpscap", 120) : null;
        persistSaved();

        if(CFG.lowGraphics){
            BOOL_SETTINGS.forEach(k => putBool(k, false));
        }
        putInt("fpscap", CFG.fpsCap);

        // 2) HUD 숨기기 + 현재 화면 위치/배율 기억
        hudWas = Vars.ui.hudGroup.visible;
        camX = Core.camera.position.x;
        camY = Core.camera.position.y;
        scaleWas = null;
        if(!CFG.hideWorld && CFG.zoomIn){
            try{
                scaleWas = Vars.renderer.getScale();
                Vars.renderer.setScale(Vars.renderer.maxZoom);
            }catch(e){ scaleWas = null; }
        }

        // 3) 마우스 기준점 초기화
        anchor = null;
        lastSet = null;
        lastMouse = 0;
    }catch(e){
        // 중간에 실패하면 바꾼 설정을 되돌리고 종료 (게임이 죽지 않게)
        Log.err("[afk-mode] enable failed: " + e);
        try{ disable(); }catch(e2){}
        toast("AFK failed (see log)");
    }
}

function disable(){
    if(!on) return;
    on = false;

    BOOL_SETTINGS.forEach(k => restoreSetting(k, "bool"));
    restoreSetting("fpscap", "int");
    saved = {};
    try{ Core.settings.remove("afk-saved"); }catch(e){}

    if(scaleWas !== null){
        try{ Vars.renderer.setScale(scaleWas); }catch(e){}
        scaleWas = null;
    }
    Vars.ui.hudGroup.visible = hudWas;
    anchor = null;
    lastSet = null;
    toast("AFK OFF");
}

function toggle(){
    if(on) disable(); else enable();
}

// 마우스(커서) 이동: 실제 OS 커서(PC) + 서버로 보내지는 시점/조준 위치
function tickMouse(){
    var now = Time.millis();
    if(now - lastMouse < CFG.mouseInterval) return;
    lastMouse = now;
    angle += 0.6;
    var cx = Math.cos(angle), cy = Math.sin(angle);

    if(CFG.moveMouse){
        var r = getRobot();
        if(r){
            try{
                var pi = Packages.java.awt.MouseInfo.getPointerInfo();
                if(pi){
                    var loc = pi.getLocation();
                    var lx = loc.getX(), ly = loc.getY();
                    if(lastSet && (Math.abs(lx - lastSet.x) > 3 || Math.abs(ly - lastSet.y) > 3)){
                        // 사용자가 직접 마우스를 움직임 -> 기준점만 갱신하고 이번엔 건너뜀
                        anchor = {x: lx, y: ly};
                        lastSet = null;
                    }else{
                        if(!anchor) anchor = {x: lx, y: ly};
                        var nx = Math.round(anchor.x + cx * CFG.mouseRadius);
                        var ny = Math.round(anchor.y + cy * CFG.mouseRadius);
                        r.mouseMove(nx, ny);
                        lastSet = {x: nx, y: ny};
                    }
                }
            }catch(e){
                robot = null; // 사용 불가 -> 이후엔 게임 내부 방식만 사용
            }
        }
    }

    // 게임 내부 마우스 좌표 (입력 처리에 덮어써질 수 있지만 무해함)
    try{
        var p = Vars.player;
        p.mouseX = p.x + cx * 40;
        p.mouseY = p.y + cy * 40;
    }catch(e){}
}

// 매 프레임: 렌더링 최소화 + 마우스 이동
function frame(){
    if(!on) return;
    if(!Vars.state.isGame()){ disable(); return; }

    if(CFG.hideHud) Vars.ui.hudGroup.visible = false;

    var c = Core.camera;
    var t = Time.millis() / 1000;
    if(CFG.hideWorld){
        // 카메라를 맵 왼쪽 아래 바깥으로 빼면 유닛/건물이 전부 화면 밖이라 그리지 않음.
        c.position.set(-c.width / 2 - 40 + Math.cos(t) * 20, -c.height / 2 - 40 + Math.sin(t) * 20);
        c.update();
    }else{
        // 켠 순간의 화면 위치에 고정 (살짝만 흔들어서 서버에는 시점이 움직이는 것으로 보임)
        c.position.set(camX + Math.cos(t) * CFG.cameraDrift, camY + Math.sin(t) * CFG.cameraDrift);
        c.update();
    }

    tickMouse();
}

function buildUI(){
    // 토글 버튼. HUD를 숨겨도 보이도록 HUD 그룹이 아니라 Scene 최상위에 붙임.
    // 주의: Rhino는 람다를 오버로드된 메서드에 넘기면 "ambiguous" 오류가 나므로
    // Runnable을 명시적으로 만들어서 넘깁니다.
    try{
        const bt = new Table();
        bt.setFillParent(true);
        bt.touchable = Touchable.childrenOnly;
        bt.top().right(); // 오른쪽 위 (미니맵 왼쪽)
        const cell = bt.button("AFK", new Runnable({run: function(){ toggle(); }}));
        cell.size(110, 40).padTop(CFG.buttonTop).padRight(CFG.buttonRight);
        const btn = cell.get();
        // 켜져 있는 동안 버튼에 경과 시간 표시
        btn.update(new Runnable({run: function(){
            btn.setText(on ? "AFK " + elapsed() : "AFK");
        }}));
        // 로비(메인 메뉴)와 캠페인에서는 버튼 숨김
        // (요소 자신의 update/visible 콜백에 의존하지 않고, 게임 이벤트에서 직접 visible을 바꿈)
        btnTable = bt;
        Core.scene.add(bt);
        uiReady = true;
        refreshButton();
    }catch(e){
        Log.err("[afk-mode] button build failed: " + e);
    }
}

Events.on(ClientLoadEvent, e => {
    if(Vars.headless) return;
    restoreFromDisk(); // 이전에 비정상 종료됐다면 원래 설정 복원
    buildUI();
});

// 메뉴로 나가면 자동 해제 (설정이 낮은 상태로 남지 않게)
Events.on(StateChangeEvent, e => {
    menuNow = (String(e.to) == "menu");
    if(on && menuNow) disable();
    refreshButton();
});

// 맵이 로드될 때(캠페인 여부 확정) 버튼 표시 여부 갱신
Events.on(WorldLoadEvent, e => {
    refreshButton();
});

// 게임 종료 시에도 원래 설정 복원
if(typeof DisposeEvent !== "undefined"){
    Events.on(DisposeEvent, e => { if(on) disable(); });
}

// 단축키
Events.run(Trigger.update, () => {
    if(Vars.headless) return;
    if(!Core.scene.hasKeyboard() && Core.input.keyTap(KeyCodeEnum[CFG.toggleKey])) toggle();
});

// 카메라/마우스는 렌더링 직전에 적용해야 덮어써지지 않음
Events.run(Trigger.preDraw || Trigger.draw, () => {
    try{
        frame();
    }catch(e){
        // 어떤 오류가 나도 게임이 죽지 않게: 잠수 모드를 끄고 로그만 남김
        Log.err("[afk-mode] frame error: " + e);
        try{ disable(); }catch(e2){}
    }
});
