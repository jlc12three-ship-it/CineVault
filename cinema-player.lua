local overlay = mp.create_osd_overlay("ass-events")
local panel = "cinevault-controls"
local last_move, prior_x, prior_y = -10, -1, -1
local intro, intro_start, pending_intro = false, 0, false
local ready, input_enabled = false, false
local hits, last_frame = {}, ""
local gold, white, ink = "8CB8D2", "EEEFF7", "1B1516"

local logo_path = os.getenv("CINEVAULT_LOGO")
local logo_width, logo_height
local logo_checked_at = -1
local capture_path = os.getenv("CINEVAULT_CAPTURE")
local logo_geometry
local volume_until = 0
local next_render = 0
local chapters = {}
local track_menu, track_page = nil, 1
local observed_audio = {}
local kids_intro = os.getenv("CINEVAULT_KIDS") == "1"
local resuming = os.getenv("CINEVAULT_RESUME") == "1"
local intro_duration = resuming and 3.9 or 3.65
local intro_fade = 1.25

local function show_logo(scale)
    if not logo_path or logo_path == "" then return false end
    if not logo_width and mp.get_time() - logo_checked_at >= .22 then
        logo_checked_at = mp.get_time()
        local file = io.open(logo_path, "rb")
        if file then
            local width, height = (file:read(10) or ""):match("^(%d%d%d%d) (%d%d%d%d)\n$")
            file:close()
            if width and tonumber(width)>0 and tonumber(height)>0 then
                logo_width, logo_height = tonumber(width), tonumber(height)
            end
        end
    end
    if not logo_width then return false end
    local factor = math.min(216 * scale / logo_width, 57 * scale / logo_height)
    local dw = math.max(1, math.floor(logo_width * factor))
    local dh = math.max(1, math.floor(logo_height * factor))
    local x = math.floor(22 * scale)
    local y = math.floor(13 * scale)
    local geometry = table.concat({x, y, dw, dh}, ":")
    if logo_geometry == geometry then return true end
    if mp.command_native({_name="overlay-add",id=1,x=x,y=y,file=logo_path,offset=10,fmt="bgra",
        w=logo_width,h=logo_height,stride=logo_width*4,dw=dw,dh=dh}) then
        logo_geometry = geometry
        return true
    end
    return false
end

local function save_frame()
    if not capture_path or capture_path == "" or intro or pending_intro or
        mp.get_property_number("time-pos", 0) < 15 or not mp.get_property_native("video-params") then return end
    mp.commandv("screenshot-to-file", capture_path, "video")
end

local function return_home()
    save_frame()
    mp.commandv("quit", 7)
end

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
    captions = "m 3 4 l 21 4 21 20 3 20 m 5 6 l 5 18 19 18 19 6 m 7 10 l 11 10 11 12 7 12 m 13 10 l 17 10 17 12 13 12 m 7 14 l 15 14 15 16 7 16",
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

local function sparkle(x, y, size, color, alpha)
    return string.format([=[{\an7\pos(%d,%d)\fscx%d\fscy%d\p1\bord0\shad0\1c&H%s&\alpha&H%02X&}m 12 0 l 15 9 24 12 15 15 12 24 9 15 0 12 9 9{\p0}]=],
        math.floor(x-size/2), math.floor(y-size/2), math.floor(size*100/24), math.floor(size*100/24), color, alpha)
end

local function clock(seconds)
    local time = math.max(0, math.floor(seconds or 0))
    local hours = math.floor(time / 3600)
    if hours > 0 then return string.format("%d:%02d:%02d", hours, math.floor(time / 60) % 60, time % 60) end
    return string.format("%d:%02d", math.floor(time / 60), time % 60)
end

local function track_name(track, index, kind)
    local label = track.title or track.lang or ""
    if label == "" then label = (kind=="sub" and "Subtitle " or "Audio ") .. index end
    local characters = {}
    for character in label:gmatch("[%z\1-\127\194-\244][\128-\191]*") do
        if #characters == 30 then
            characters[#characters+1] = "…"
            break
        end
        characters[#characters+1] = character
    end
    return table.concat(characters)
end

local function tracks_menu(parts, right, bottom, mx, my)
    local width, row_height, rows_per_page = 230, 22, 6
    local left = right-width
    local property = track_menu=="sub" and "sid" or "aid"
    local current = tonumber(mp.get_property(property, "no"))
    if track_menu=="sub" and not mp.get_property_bool("sub-visibility", true) then current=nil end
    local tracks = {}
    if track_menu=="sub" then tracks[1] = { name="Off" } end
    for _, track in ipairs(mp.get_property_native("track-list", {})) do
        if track.type==track_menu and type(track.id)=="number" then
            tracks[#tracks+1]={id=track.id, name=track_name(track,#tracks+1,track_menu)}
        end
    end
    local pages=math.max(1,math.ceil(#tracks/rows_per_page))
    track_page=math.min(track_page,pages)
    local first=(track_page-1)*rows_per_page+1
    local count=math.max(1,math.min(rows_per_page,#tracks-first+1))
    local pager=pages>1 and 24 or 0
    local top=bottom-30-count*row_height-pager
    parts[#parts+1]=rect(left,top,width,bottom-top,ink,6)
    parts[#parts+1]=rect(left,top,width,1,gold,85)
    local function entry(x1,y1,x2,y2,label,selected,action)
        local hot=mx>=x1 and mx<=x2 and my>=y1 and my<=y2
        if selected or hot then parts[#parts+1]=rect(x1,y1,x2-x1,y2-y1,gold,selected and 204 or 227) end
        parts[#parts+1]=text(x1+8,(y1+y2)/2,label,11,selected and gold or white,4)
        if action then hits[#hits+1]={x1,y1,x2,y2,action} end
    end
    entry(left+4,top+4,left+82,top+25,"Audio",track_menu=="audio",function()track_menu="audio";track_page=1 end)
    entry(left+84,top+4,right-28,top+25,"Subtitles",track_menu=="sub",function()track_menu="sub";track_page=1 end)
    entry(right-26,top+4,right-4,top+25,"×",false,function()track_menu=nil end)
    for row=1,count do
        local track=tracks[first+row-1]
        local y=top+28+(row-1)*row_height
        if track then
            local selected=track.id==current
            entry(left+4,y,right-4,y+row_height,track.name,selected,function()
                if track.id then
                    mp.set_property_number(property,track.id)
                    if track_menu=="sub" then mp.set_property_bool("sub-visibility",true) end
                else
                    mp.set_property(property,"no")
                end
            end)
        else
            entry(left+4,y,right-4,y+row_height,"No audio tracks",false)
        end
    end
    if pages>1 then
        local y=bottom-24
        entry(left+4,y,left+67,y+21,"‹ Prev",false,track_page>1 and function()track_page=track_page-1 end or nil)
        parts[#parts+1]=text(left+width/2,y+10,track_page.." / "..pages,10,gold,5)
        entry(right-69,y,right-4,y+21,"Next ›",false,track_page<pages and function()track_page=track_page+1 end or nil)
    end
    hits[#hits+1]={left,top,right,bottom,function()end}
end

local function volume_bar(parts, x, y, muted, volume)
    local width = 48
    parts[#parts+1] = rect(x-43,y-9,86,18,ink,16)
    parts[#parts+1] = rect(x-34,y-1,width,2,white,165)
    local fill = math.min(1, math.max(0, volume/100))*width
    if not muted and fill>=1 then parts[#parts+1] = rect(x-34,y-1,fill,2,gold) end
    parts[#parts+1] = text(x+37,y,muted and "Mute" or math.floor(volume+.5).."%",9,gold,6)
end

local function render()
    if not ready then return end
    local now = mp.get_time()
    if now < next_render then return end
    local width, height = mp.get_osd_size()
    if width <= 0 or height <= 0 then return end
    if pending_intro then
        pending_intro=false
        intro=true
        intro_start=now
        local was_paused=mp.get_property_bool("pause",false)
        mp.set_property_bool("pause",true)
        if not was_paused then mp.add_timeout(intro_duration,function() mp.set_property_bool("pause",false) end) end
    end
    local scale = math.min(width / 960, height / 540)
    local w, h = math.floor(width / scale), math.floor(height / scale)
    local mouse = mp.get_property_native("mouse-pos", {})
    local x, y = (mouse.x or -1) / scale, (mouse.y or -1) / scale
    if x ~= prior_x or y ~= prior_y then
        prior_x, prior_y = x, y
        last_move = now
    end
    local visible = track_menu or mouse.hover and (now - last_move < 2.4 or y >= h - 76) or mp.get_property_bool("pause", false)
    local volume_feedback = now < volume_until
    next_render = (intro or visible or volume_feedback) and 0 or now + .12
    local parts = {}
    if (intro or not visible) and logo_geometry then
        mp.commandv("overlay-remove", 1)
        logo_geometry = nil
    end
    hits = {}
    if intro then
        local elapsed = now - intro_start
        local rise = math.min(1, elapsed / .95)
        local fade = math.max(0, math.min(1, (elapsed-(intro_duration-intro_fade))/intro_fade))
        local blend = rise*rise*(3-2*rise) * (1-fade*fade*(3-2*fade))
        if elapsed < intro_duration then
            local logo_alpha = math.floor(255*(1-blend))
            parts[#parts+1] = rect(0, 0, w, h, kids_intro and "423351" or "090709", logo_alpha)
            local step = math.min(1, elapsed/1.85)
            local travel = .095 * (1 - step^3*(10-15*step+6*step^2))
            local size = 2.28
            local logo_color = gold
            if kids_intro then
                size = 2.2 + .10*step
                logo_color = "A2D9FF"
                travel = .30 * travel
                local colors = {"B4B5FF", "E7C4AD", "BCC6FB", "A2D9FF"}
                for i=1,12 do
                    local angle = i * math.pi / 6
                    local radius = (90 + (i % 3)*26) * (.78 + .22*step)
                    local pulse = 11 + (i % 3)*6 + 2*math.sin(step*math.pi)
                    parts[#parts+1] = sparkle(w/2 + math.cos(angle)*radius*1.45,
                        h/2 + math.sin(angle)*radius, pulse, colors[i % 4 + 1], logo_alpha)
                end
            end
            local px = math.floor(w/2-60*size)
            local py = math.floor(h/2-60*size + .82*h*travel)
            parts[#parts+1] = string.format([=[{\an7\pos(%d,%d)\fscx%d\fscy%d\bord0\shad0\1c&H%s&\alpha&H%02X&\p1}m 27 29 l 39 29 60 77 81 29 93 29 65 94 55 94{\p0}]=],
                px, py, math.floor(size*100), math.floor(size*100), logo_color, logo_alpha)
            for i=0,3 do
                parts[#parts+1]=rect(px+7*size,py+(24+i*21)*size,8*size,9*size,logo_color,logo_alpha)
                parts[#parts+1]=rect(px+105*size,py+(24+i*21)*size,8*size,9*size,logo_color,logo_alpha)
            end
        else
            intro = false
            last_move = -10
        end
    elseif visible then
        local left, right = 22, w - 22
        local position = mp.get_property_number("time-pos", 0)
        local duration = mp.get_property_number("duration", 0)
        local progress = (right-left)*(duration > 0 and math.min(1, math.max(0, position/duration)) or 0)
        local track, line = h-52, h-24
        local hovering_track = x>=left and x<=right and math.abs(y-track)<=12
        for i=0,15 do
            parts[#parts+1]=rect(0,h-80+i*5,w,5,ink,249-i*12)
        end
        local stroke=hovering_track and 3 or 2
        parts[#parts+1]=rect(left,track-math.floor(stroke/2),right-left,stroke,white,170)
        if progress>1 then parts[#parts+1]=rect(left,track-math.floor(stroke/2),progress,stroke,gold) end
        if duration>0 then
            local previous_marker=left
            for _,chapter in ipairs(chapters) do
                if type(chapter.time)=="number" and chapter.time>0 and chapter.time<duration then
                    local marker=left+(right-left)*chapter.time/duration
                    if marker-previous_marker>=5 then
                        parts[#parts+1]=rect(marker,track-7,1,6,gold,marker<=left+progress and 45 or 120)
                        previous_marker=marker
                    end
                end
            end
        end
        parts[#parts+1]=badge(left+progress,track,hovering_track and 4 or 3,gold)
        if duration>0 then
            hits[#hits+1]={left,track-10,right,track+10,function(mouse_x)
                mp.commandv("seek",tostring((mouse_x-left)/(right-left)*100),"absolute-percent+keyframes")
            end}
            if hovering_track then
                local label=clock((x-left)/(right-left)*duration)
                local center=math.min(right-30,math.max(left+30,x))
                parts[#parts+1]=rect(center-29,track-34,58,19,ink,18)
                parts[#parts+1]=text(center,track-24,label,11,gold,5)
            end
        end
        local function button(cx,cy,name,label,action,primary,icon_size,active)
            local bounds=11
            local hovered=math.abs(x-cx)<=bounds and math.abs(y-cy)<=bounds
            if primary or hovered then
                parts[#parts+1]=badge(cx,cy,primary and 11 or 10,primary and gold or white,primary and 0 or 215)
            end
            parts[#parts+1]=glyph(cx,cy,name,icon_size or (primary and 13 or 12),primary and ink or ((hovered or active) and gold or white))
            if hovered and label then
                parts[#parts+1]=text(cx,cy+(cy<100 and 17 or -43),label,10,white,5)
            end
            hits[#hits+1]={cx-bounds,cy-bounds,cx+bounds,cy+bounds,action}
        end
        local paused=mp.get_property_bool("pause",false)
        local muted=mp.get_property_bool("mute",false)
        local fullscreen=mp.get_property_bool("fullscreen",false)
        button(left+11,line,paused and "play" or "pause",paused and "Play" or "Pause",function() mp.commandv("cycle","pause") end,true)
        button(left+37,line,"back","Back 10 seconds",function() mp.commandv("seek","-10","relative+keyframes") end)
        button(left+62,line,"forward","Forward 10 seconds",function() mp.commandv("seek","10","relative+keyframes") end)
        parts[#parts+1]=text(left+81,line,clock(position).." / "..clock(duration),11,white,4)
        local volume_x=right-86
        local volume_y=track-23
        local volume_hover=mouse.hover and (
            math.abs(x-volume_x)<=11 and y>=volume_y and y<=line+11
            or math.abs(x-volume_x)<=43 and math.abs(y-volume_y)<=9)
        button(volume_x,line,muted and "mute" or "volume",nil,function()
            mp.set_property_bool("mute",not muted)
        end,false,9)
        if volume_feedback or volume_hover then
            volume_bar(parts,volume_x,volume_y,muted,mp.get_property_number("volume",100))
            hits[#hits+1]={volume_x-34,volume_y-9,volume_x+14,volume_y+9,function(mouse_x)
                mp.set_property_number("volume", (mouse_x-volume_x+34)/48*100)
                mp.set_property_bool("mute", false)
            end}
        end
        local captions_on=tonumber(mp.get_property("sid","no")) and mp.get_property_bool("sub-visibility",true)
        button(right-61,line,"captions",not track_menu and "Audio and subtitles" or nil,function()
            if track_menu then track_menu=nil else track_menu="sub";track_page=1 end
        end,false,12,track_menu or captions_on)
        if track_menu then tracks_menu(parts,right,track-14,x,y) end
        button(right-36,line,"info","File info",function() mp.commandv("script-binding","stats/display-stats-toggle") end)
        button(right-11,line,fullscreen and "shrink" or "expand",fullscreen and "Exit fullscreen" or "Fullscreen",function() mp.commandv("cycle","fullscreen") end)
        button(right-11,20,"close","Return to Home",return_home)
        if not show_logo(scale) then
            local title=mp.get_property("media-title","CineVault"):gsub("%.[%w]+$","")
            parts[#parts+1]=text(left,20,title,15,gold,4)
        end
    elseif volume_feedback then
        volume_bar(parts,w-108,h-50,mp.get_property_bool("mute",false),mp.get_property_number("volume",100))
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
    next_render=0
    pending_intro=mp.get_property("options/vo","")~="null"
    render()
end)
mp.add_forced_key_binding("ESC", "cinevault-return-home", return_home)
mp.add_forced_key_binding("MBTN_LEFT_DBL", "cinevault-double-click-home", function()
    if not input_enabled then return_home() end
end)
mp.observe_property("pause", "bool", function(_, paused)
    next_render=0
    if ready and paused then save_frame() end
end)
mp.observe_property("mouse-pos", "native", function() next_render=0 end)
mp.observe_property("chapter-list", "native", function(_, value) chapters=value or {} end)
local function on_audio_change(name, value)
    if ready and observed_audio[name] ~= nil and observed_audio[name] ~= value then
        volume_until = mp.get_time() + 1.4
        next_render=0
    end
    observed_audio[name] = value
end
mp.observe_property("volume", "number", on_audio_change)
mp.observe_property("mute", "bool", on_audio_change)
mp.add_periodic_timer(.033,render)
