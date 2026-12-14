local overlay = mp.create_osd_overlay("ass-events")
local panel = "cinevault-controls"
local last_move, prior_x, prior_y = -10, -1, -1
local intro, intro_start, pending_intro = false, 0, false
local ready, input_enabled = false, false
local hits, last_frame = {}, ""
local gold, white, ink = "8CB8D2", "EEEFF7", "1B1516"

local function rect(x, y, w, h, color, alpha)
    return string.format([=[{\an7\pos(%d,%d)\p1\bord0\shad0\1c&H%s&\alpha&H%02X&}m 0 0 l %d 0 %d %d 0 %d{\p0}]=],
        math.floor(x), math.floor(y), color, alpha or 0, math.floor(w), math.floor(w), math.floor(h), math.floor(h))
end

local function text(x, y, value, size, color, alignment)
    local escaped = mp.command_native({"escape-ass", value}) or ""
    return string.format([=[{\an%d\pos(%d,%d)\fnSegoe UI\fs%d\b1\bord0\shad0\1c&H%s&}%s]=],
        alignment or 7, math.floor(x), math.floor(y), size, color, escaped)
end

local icons = {
    play = "m 7 4 l 21 12 7 20",
    pause = "m 5 4 l 10 4 10 20 5 20 m 14 4 l 19 4 19 20 14 20",
    back = "m 3 3 l 3 10 10 10 7 7 b 12 3 19 7 19 12 b 19 17 14 21 9 19 b 7 18 5 16 5 13 l 3 13 b 3 17 6 20 9 21 b 15 23 22 18 22 12 b 22 4 13 1 7 5",
    forward = "m 21 3 l 17 5 b 11 1 2 4 2 12 b 2 18 9 23 15 21 b 18 20 21 17 21 13 l 19 13 b 19 16 17 18 15 19 b 10 21 5 17 5 12 b 5 7 12 3 17 7 l 14 10 21 10",
    volume = "m 3 9 l 7 9 13 4 13 20 7 15 3 15 m 15 7 b 20 9 20 15 15 17 l 15 15 b 18 14 18 10 15 9 m 17 3 b 25 7 25 17 17 21 l 17 19 b 22 16 22 8 17 5",
    mute = "m 3 9 l 7 9 13 4 13 20 7 15 3 15 m 16 8 l 18 8 20 10 22 8 24 8 24 10 22 12 24 14 24 16 22 16 20 14 18 16 16 16 16 14 18 12 16 10",
    info = "m 11 4 l 14 4 14 7 11 7 m 11 10 l 14 10 14 20 11 20",
    expand = "m 3 3 l 10 3 10 6 6 6 6 10 3 10 m 14 3 l 21 3 21 10 18 10 18 6 14 6 m 3 14 l 6 14 6 18 10 18 10 21 3 21 m 18 14 l 21 14 21 21 14 21 14 18 18 18",
    shrink = "m 7 3 l 10 3 10 10 3 10 3 7 7 7 m 14 3 l 17 3 17 7 21 7 21 10 14 10 m 3 14 l 10 14 10 21 7 21 7 17 3 17 m 14 14 l 21 14 21 17 17 17 17 21 14 21",
    close = "m 5 3 l 12 10 19 3 21 5 14 12 21 19 19 21 12 14 5 21 3 19 10 12 3 5"
}
local function glyph(x, y, name, size, color)
    return string.format([=[{\an7\pos(%d,%d)\fscx%d\fscy%d\p1\bord0\shad0\1c&H%s&}%s{\p0}]=],
        math.floor(x-size/2),math.floor(y-size/2),math.floor(size*100/24),math.floor(size*100/24),color,icons[name])
end
local function badge(x,y,r,color,alpha)
    local k=math.floor(r*.5523)
    return string.format([=[{\an7\pos(%d,%d)\p1\bord0\shad0\1c&H%s&\alpha&H%02X&}m %d 0 b %d 0 %d %d %d %d b %d %d %d %d %d %d b %d %d 0 %d 0 %d b 0 %d %d 0 %d 0{\p0}]=],
        math.floor(x-r),math.floor(y-r),color,alpha or 0,r,r+k,2*r,r-k,2*r,r,2*r,r+k,r+k,2*r,r,2*r,r-k,2*r,r+k,r,r-k,r-k,r)
end

local function clock(seconds)
    local time = math.max(0, math.floor(seconds or 0))
    local hours = math.floor(time / 3600)
    if hours > 0 then return string.format("%d:%02d:%02d", hours, math.floor(time / 60) % 60, time % 60) end
    return string.format("%d:%02d", math.floor(time / 60), time % 60)
end

local function render()
    local width, height = mp.get_osd_size()
    if not ready or width <= 0 or height <= 0 then return end
    if pending_intro then
        pending_intro=false
        intro=true
        intro_start=mp.get_time()
        local was_paused=mp.get_property_bool("pause",false)
        mp.set_property_bool("pause",true)
        if not was_paused then mp.add_timeout(1.40,function() mp.set_property_bool("pause",false) end) end
    end
    local scale = math.min(width / 960, height / 540)
    local w, h = math.floor(width / scale), math.floor(height / scale)
    local now = mp.get_time()
    local mouse = mp.get_property_native("mouse-pos", {})
    local x, y = (mouse.x or -1) / scale, (mouse.y or -1) / scale
    if x ~= prior_x or y ~= prior_y then
        prior_x, prior_y = x, y
        last_move = now
    end
    local visible = mouse.hover and (now - last_move < 2.4 or y >= h - 142) or mp.get_property_bool("pause", false)
    local parts = {}
    hits = {}
    if intro then
        local elapsed = now - intro_start
        local fade = math.max(0, math.min(1, (elapsed - 1.40) / .75))
        if elapsed < 2.15 then
            parts[#parts+1] = rect(0, 0, w, h, "090709", math.floor(255*fade))
            local step = math.min(1, elapsed/1.05)
            local travel = 1 - step^3*(10-15*step+6*step^2)
            local size = 2.28
            local px = math.floor(w/2-60*size)
            local py = math.floor(h/2-60*size + .82*h*travel)
            local logo_alpha = math.floor(255*fade)
            parts[#parts+1] = string.format([=[{\an7\pos(%d,%d)\fscx%d\fscy%d\bord0\shad0\1c&H%s&\alpha&H%02X&\p1}m 27 29 l 39 29 60 77 81 29 93 29 65 94 55 94{\p0}]=],
                px, py, math.floor(size*100), math.floor(size*100), gold, logo_alpha)
            for i=0,3 do
                parts[#parts+1]=rect(px+7*size,py+(24+i*21)*size,8*size,9*size,gold,logo_alpha)
                parts[#parts+1]=rect(px+105*size,py+(24+i*21)*size,8*size,9*size,gold,logo_alpha)
            end
        else
            intro = false
            last_move = -10
        end
    elseif visible then
        local left, right = 40, w - 40
        local position = mp.get_property_number("time-pos", 0)
        local duration = mp.get_property_number("duration", 0)
        local progress = (right-left)*(duration > 0 and math.min(1, math.max(0, position/duration)) or 0)
        local track, line = h-113, h-55
        local hovering_track = x>=left and x<=right and math.abs(y-track)<=12
        for i=0,16 do
            parts[#parts+1]=rect(0,h-170+i*10,w,10,ink,math.floor(247-i*13.7))
        end
        local stroke=hovering_track and 8 or 5
        parts[#parts+1]=rect(left,track-math.floor(stroke/2),right-left,stroke,white,170)
        if progress>1 then parts[#parts+1]=rect(left,track-math.floor(stroke/2),progress,stroke,gold) end
        parts[#parts+1]=badge(left+progress,track,hovering_track and 7 or 5,gold)
        if duration>0 then
            hits[#hits+1]={left,track-13,right,track+13,function(mouse_x)
                mp.commandv("seek",tostring((mouse_x-left)/(right-left)*100),"absolute-percent+keyframes")
            end}
            if hovering_track then
                parts[#parts+1]=text(math.min(right-23,math.max(left+23,x)),track-21,clock((x-left)/(right-left)*duration),16,white,5)
            end
        end
        local function button(cx,cy,name,label,action,primary)
            local bounds=primary and 31 or 27
            local hovered=math.abs(x-cx)<=bounds and math.abs(y-cy)<=bounds
            if primary or hovered then
                parts[#parts+1]=badge(cx,cy,primary and 28 or 25,primary and gold or white,primary and 0 or 215)
            end
            parts[#parts+1]=glyph(cx,cy,name,primary and 31 or 26,primary and ink or (hovered and gold or white))
            if hovered then
                parts[#parts+1]=text(cx,cy+(cy<100 and 42 or 40),label,13,white,5)
            end
            hits[#hits+1]={cx-bounds,cy-bounds,cx+bounds,cy+bounds,action}
        end
        local paused=mp.get_property_bool("pause",false)
        local muted=mp.get_property_bool("mute",false)
        local fullscreen=mp.get_property_bool("fullscreen",false)
        button(left+28,line,paused and "play" or "pause",paused and "Play" or "Pause",function() mp.commandv("cycle","pause") end,true)
        button(left+93,line,"back","Back 10 seconds",function() mp.commandv("seek","-10","relative+keyframes") end)
        button(left+149,line,"forward","Forward 10 seconds",function() mp.commandv("seek","10","relative+keyframes") end)
        parts[#parts+1]=text(left+191,line-7,clock(position).." / "..clock(duration),17,white,4)
        button(right-144,line,muted and "mute" or "volume",muted and "Unmute" or "Mute",function() mp.commandv("cycle","mute") end)
        button(right-86,line,"info","File info",function() mp.commandv("script-binding","stats/display-stats-toggle") end)
        button(right-28,line,fullscreen and "shrink" or "expand",fullscreen and "Exit fullscreen" or "Fullscreen",function() mp.commandv("cycle","fullscreen") end)
        button(right-27,44,"close","Close player",function() mp.commandv("quit") end)
        parts[#parts+1]=text(left,36,mp.get_property("media-title","CineVault"),19,white)
    end
    local interactive = false
    for _, hit in ipairs(hits) do
        if mouse.hover and x>=hit[1] and y>=hit[2] and x<=hit[3] and y<=hit[4] then interactive=true;break end
    end
    if interactive~=input_enabled then
        if interactive then mp.enable_key_bindings(panel) else mp.disable_key_bindings(panel) end
        input_enabled=interactive
    end
    local frame = table.concat(parts,"\n")
    if frame ~= last_frame or overlay.res_x ~= w or overlay.res_y ~= h then
        overlay.res_x,overlay.res_y,overlay.data=w,h,frame
        overlay:update()
        last_frame=frame
    end
end

mp.set_key_bindings({{"MBTN_LEFT",function()
    for _,hit in ipairs(hits) do
        if prior_x>=hit[1] and prior_y>=hit[2] and prior_x<=hit[3] and prior_y<=hit[4] then
            hit[5](prior_x)
            return
        end
    end
end}},panel,"force")
mp.disable_key_bindings(panel)
mp.register_event("file-loaded",function()
    ready=true
    pending_intro=mp.get_property("options/vo","")~="null"
    render()
end)
mp.add_periodic_timer(.033,render)
