import { FC, useMemo } from "react";
import { ISwitchableProps } from "../@types/props";
import Switch, { Item } from "react-switchable-next";
import "react-switchable-next/dist/index.esm.css";
import { INamesStringMap } from "../@types/global";
import "../styles/Switchable.css";

import { NO_STRING_ID, NO_STRING_NAME } from "../Constants";

interface SwitchOptionEntry {
  optionKey: string;
  strName: string;
  strId: number;
}

const Switchable: FC<ISwitchableProps> = ({setNamesStringMap, orgName, suggestions, selected}) => {
  const { optionEntries, optionLookup } = useMemo(() => {
    const entries: SwitchOptionEntry[] = Object.entries(suggestions).map(
      ([strName, stringId], idx) => ({
        optionKey: `opt_${idx}`,
        strName,
        strId: stringId,
      })
    );
    entries.push({
      optionKey: "other",
      strName: NO_STRING_NAME,
      strId: NO_STRING_ID,
    });

    const lookup = new Map<string, { strName: string; strId: number }>();
    for (const entry of entries) {
      lookup.set(entry.optionKey, {
        strName: entry.strName,
        strId: entry.strId,
      });
    }
    return { optionEntries: entries, optionLookup: lookup };
  }, [suggestions]);

  const onItemChanged = (value: string) => {
    const entry = optionLookup.get(value);
    if (!entry) return;
    setNamesStringMap((prev: INamesStringMap): INamesStringMap => ({
      ...prev,
      [orgName]: {
        stringName: entry.strName,
        stringId: entry.strId,
      },
    }));
  };

  const createItems = () => {
    return optionEntries.map(({ optionKey, strName }) => (
      <Item
        key={optionKey}
        default={selected === strName}
        value={optionKey}
      >
        {strName}
      </Item>
    ));
  };

  return (
    <div className="fieldset-container suggestionsSwitch">
      <label className="protein-label">{orgName}:</label>
      {/* @ts-ignore */}
      <Switch name={orgName} onItemChanged={onItemChanged}>
        {createItems()}
      </Switch>
    </div>
  );
};

export default Switchable;
