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
        if not was_paused then mp.add_timeout(.73,function() mp.set_property_bool("pause",false) end) end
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
    local visible = mouse.hover and (now - last_move < 2.4 or y >= h - 118) or mp.get_property_bool("pause", false)
    local parts = {}
    hits = {}
    if intro then
        local elapsed = now - intro_start
        local fade = math.max(0, math.min(1, (elapsed - 0.65) / 0.62))
        if elapsed < 1.27 then
            parts[#parts+1] = rect(0, 0, w, h, "090709", math.floor(255*fade))
            local start = math.min(1, elapsed/.72)
            local flutter = (1-start)*math.sin(elapsed*83)
            local size = 2.18 + .13*start + .022*flutter
            local px = math.floor(w/2-60*size + 5*flutter)
            local py = math.floor(h/2-60*size + 4*(1-start)*math.cos(elapsed*97))
            local logo_alpha = math.floor(math.min(255,255*fade+18*math.abs(flutter)))
            local scratch_alpha = math.floor(225 + 30*fade)
            parts[#parts+1]=rect(w*.17+16*flutter,0,1,h,gold,scratch_alpha)
            parts[#parts+1]=rect(w*.79-18*flutter,0,1,h,gold,math.min(255,scratch_alpha+12))
            parts[#parts+1] = string.format([=[{\an7\pos(%d,%d)\fscx%d\fscy%d\bord0\shad0\1c&H%s&\alpha&H%02X&\p1}m 27 29 l 39 29 60 77 81 29 93 29 65 94 55 94{\p0}]=],
                px, py, math.floor(size*100), math.floor(size*100), gold, logo_alpha)
            for i=0,3 do
                parts[#parts+1]=rect(px+7*size,py+(24+i*21)*size,8*size,9*size,gold,logo_alpha)
                parts[#parts+1]=rect(px+105*size,py+(24+i*21)*size,8*size,9*size,gold,logo_alpha)
            end
        else
            intro = false
        end
    elseif visible then
        local left, right = 34, w - 34
        local position = mp.get_property_number("time-pos", 0)
        local duration = mp.get_property_number("duration", 0)
        local amount = duration > 0 and math.min(1, math.max(0, position/duration)) or 0
        for i=0,11 do parts[#parts+1]=rect(0,h-124+i*10,w,10,ink,math.floor(238-i*18)) end
        local track = h-91
        parts[#parts+1] = rect(left,track,right-left,4,white,145)
        local progress = (right-left)*amount
        if progress > 1 then parts[#parts+1]=rect(left,track,progress,4,gold) end
        parts[#parts+1]=rect(left+progress-4,track-3,8,10,gold)
        if duration > 0 then
            hits[#hits+1]={left,track-12,right,track+12,function(mouse_x)
                mp.commandv("seek", tostring((mouse_x-left)/(right-left)*100), "absolute-percent+keyframes")
            end}
        end
        local function button(x0, label, action, width0)
            local hovered=x>=x0 and x<=x0+width0 and y>=h-64 and y<=h-20
            if hovered then parts[#parts+1]=rect(x0,h-64,width0,44,white,215) end
            parts[#parts+1]=text(x0+width0/2,h-42,label,17,hovered and gold or white,5)
            hits[#hits+1]={x0,h-64,x0+width0,h-20,action}
        end
        button(left,mp.get_property_bool("pause",false) and "Play" or "Pause",function() mp.commandv("cycle","pause") end,65)
        button(left+72,"−10s",function() mp.commandv("seek","-10","relative+keyframes") end,55)
        button(left+133,"+10s",function() mp.commandv("seek","10","relative+keyframes") end,55)
        parts[#parts+1]=text(left+200,h-42,clock(position).." / "..clock(duration),16,white,4)
        button(right-217,mp.get_property_bool("mute",false) and "Unmute" or "Mute",function() mp.commandv("cycle","mute") end,66)
        button(right-144,"Info",function() mp.commandv("script-binding","stats/display-stats-toggle") end,56)
        button(right-80,mp.get_property_bool("fullscreen",false) and "Window" or "Full screen",function() mp.commandv("cycle","fullscreen") end,80)
        hits[#hits+1]={right-64,18,right,60,function() mp.commandv("quit") end}
        parts[#parts+1]=rect(right-64,18,64,42,ink,35)
        parts[#parts+1]=text(right-32,39,"Close",16,white,5)
        parts[#parts+1]=text(left,34,mp.get_property("media-title","CineVault"),19,white)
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
