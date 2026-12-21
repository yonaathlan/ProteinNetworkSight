import { FC, useState, useLayoutEffect, useRef } from "react";
import { ContextMenuProps } from "../@types/props";
import "../styles/ContextMenu.css";
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

const ContextMenu: FC<ContextMenuProps> = ({ position, depth, items }) => {
  const [activeSubMenu, setActiveSubMenu] = useState<string | null>(null);
  const [adjustedY, setAdjustedY] = useState<number>(position.y);
  const [subMenuPos, setSubMenuPos] = useState<{ x: number; y: number } | null>(null);
  const subMenuXPosRef = useRef<number>(-1);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    subMenuXPosRef.current = -1;
    if (depth === 0 && menuRef.current) {
      const menuRect = menuRef.current.getBoundingClientRect();
      const screenHeight = window.innerHeight;
      const nextY =
        position.y + menuRect.height > screenHeight
          ? position.y - menuRect.height
          : position.y;
      setAdjustedY(nextY);
    } else {
      setAdjustedY(position.y);
    }
  }, [depth, items.length, position.x, position.y]);

  const handleOptionMouseEnter = (
    item: ContextMenuProps['items'][number],
    index: number
  ) => {
    if (item.submenu) {
      const element = document.getElementById(
        "menuItem" + String(depth) + "_" + String(index)
      );
      if (!element) {
        setSubMenuPos({ x: position.x + 50, y: adjustedY + 50 });
      } else {
        const rect = element.getBoundingClientRect();
        if (subMenuXPosRef.current === -1) {
          subMenuXPosRef.current = rect.right;
        }
        setSubMenuPos(
          getOverflowPosition(
            { x: subMenuXPosRef.current, y: adjustedY + rect.height * index },
            rect.height,
            item.submenu.length
          )
        );
      }
    } else {
      setSubMenuPos(null);
    }
    setActiveSubMenu(item.label);
  };

  const handleOptionMouseLeave = () => {
    setActiveSubMenu(null);
    setSubMenuPos(null);
  };

  const getOverflowPosition = (root: { x: number; y: number }, itemHeight: number, numItems: number) => {
    let newPos = {x: root.x, y: root.y};

    let length = (itemHeight * (numItems - 1));
    if ( root.y + length + itemHeight > window.innerHeight){
      newPos.y = root.y - length;
    }
    return newPos;
  }

  return (
    <div ref={depth === 0 ? menuRef : undefined} style={{ top: adjustedY, left: position.x, zIndex: depth + 1 }} className="custom-context-menu">
      {items.map((item, index) => (
          <div
            id={"menuItem" + String(depth) + "_" + String(index)}
            key={index}
            className="option"
            onClick={item.onClick}
            onMouseEnter={() => handleOptionMouseEnter(item, index)}
            onMouseLeave={handleOptionMouseLeave}
          > 
            <FontAwesomeIcon className="icon" icon={item.icon} fixedWidth={true}/>
            {item.label}
            {item.submenu && (activeSubMenu === item.label || item.submenu.some((subItem) => subItem.label === activeSubMenu)) && (
            <ContextMenu // submenu
            position={subMenuPos ?? { x: position.x + 50, y: adjustedY + 50 }}
            depth={depth + 1}
            items={item.submenu}
            />
          )}
          </div>
      ))}
    </div>
  );
};

export default ContextMenu;