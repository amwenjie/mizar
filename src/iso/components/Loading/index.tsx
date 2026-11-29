import React from "react";
import { defineStateful } from "../../defineStateful.js";
import { useModuleState } from "../../libs/moduleScope.js";
import { IProps } from "./interface.js";
import reducer from "./reducer.js";
import * as style from "./index.css";

export function Loading(props: IProps) {
    const showLoading = useModuleState((state: any) => state && state.showLoading);
    if (showLoading) {
        if (props.content) {
            if (typeof props.content === "string") {
                return (<img className={(style as any).loading} src={props.content} />);
            } else if (props.content) {
                const CuzLoading = props.content;
                return <CuzLoading />;
            }
        } else {
            return (<div className={`${(style as any).loading} ${(style as any).css}`} />);
        }
    }
    return null;
}

export const getReducerName = (id: string) => {
    return id + ".common.loading";
};

export default function (id: string) {
    return defineStateful(Loading, reducer(id), getReducerName(id));
}
